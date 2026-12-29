"""Google OIDC and Calendar behavior against signed offline provider fixtures."""
import base64
import hashlib
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jose import jwt
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.api import google_calendar as google
from app.core.security import create_access_token, decode_token
from app.database import Base, get_db
from app.models import User

CALENDAR_ID = "fixtures@example.invalid"
EVENTS_URL = f"{google.CALENDAR_API}/calendars/fixtures%40example.invalid/events"


def as_base64(number):
    return base64.urlsafe_b64encode(number.to_bytes((number.bit_length() + 7) // 8, "big")).rstrip(b"=").decode()


def private_pem(key):
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption())


class GoogleCalendarTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        provider_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.provider_key = private_pem(provider_key)
        cls.wrong_key = private_pem(rsa.generate_private_key(public_exponent=65537, key_size=2048))
        numbers = provider_key.public_key().public_numbers()
        cls.jwks = {"keys": [{
            "kid": "offline-key", "kty": "RSA", "use": "sig", "alg": "RS256",
            "n": as_base64(numbers.n), "e": as_base64(numbers.e),
        }]}

    def setUp(self):
        temporary_root = Path(__file__).resolve().parents[2] / ".tmp"
        temporary_root.mkdir(exist_ok=True)
        directory = self.enterContext(tempfile.TemporaryDirectory(dir=temporary_root))
        engine = create_engine(f"sqlite:///{Path(directory) / 'google.db'}")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        self.sessions = sessionmaker(engine, autoflush=False)
        with self.sessions() as db:
            db.add_all(User(username=name, hashed_password="unused") for name in ("owner", "other"))
            db.commit()
        self.config = SimpleNamespace(
            GOOGLE_OAUTH_ENABLED=True,
            GOOGLE_OAUTH_CLIENT_ID="fixture-client",
            GOOGLE_OAUTH_CLIENT_SECRET="fixture-secret",
            GOOGLE_OAUTH_REDIRECT_URI="https://lms.example/api/google/callback",
            GOOGLE_CALENDAR_TOKEN_KEY=Fernet.generate_key().decode(),
        )
        self.clock = 1_800_000_000
        self.requests = []
        self.codes = {}
        self.events_status = 200
        self.refresh_status = 200
        self.event_tokens = set()
        self.refresh_tokens = set()
        self.events_version = 1
        self.enterContext(patch.object(google, "settings", self.config))
        self.enterContext(patch.object(google, "_now", lambda: self.clock))
        self.enterContext(patch.object(google, "_google_client", self.provider_client))

        app = FastAPI()
        app.include_router(google.router)

        def isolated_db():
            with self.sessions() as db:
                yield db

        app.dependency_overrides[get_db] = isolated_db
        self.client = self.enterContext(TestClient(app, base_url="https://lms.example"))
        self.owner = self.auth("owner")
        self.other = self.auth("other")

    @staticmethod
    def auth(name):
        return {"Authorization": f"Bearer {create_access_token({'sub': name})}"}

    def provider_client(self):
        return httpx.Client(transport=httpx.MockTransport(self.provider_response))

    def provider_response(self, request):
        self.requests.append((request.method, str(request.url).split("?")[0]))
        url = str(request.url).split("?")[0]
        if url == google.TOKEN_URL:
            form = parse_qs(request.content.decode())
            self.assertEqual(form["client_secret"], [self.config.GOOGLE_OAUTH_CLIENT_SECRET])
            if form["grant_type"] == ["refresh_token"]:
                self.assertIn(form["refresh_token"][0], self.refresh_tokens)
                if self.refresh_status == 400:
                    return httpx.Response(400, json={"error": "invalid_grant", "error_description": "keep private"})
                if self.refresh_status != 200:
                    return httpx.Response(self.refresh_status, json={})
                token = f"refreshed-{len(self.requests)}"
                self.event_tokens.add(token)
                return httpx.Response(200, json={"access_token": token, "expires_in": 3600, "token_type": "Bearer"})
            self.assertEqual(form["grant_type"], ["authorization_code"])
            self.assertEqual(form["redirect_uri"], [self.config.GOOGLE_OAUTH_REDIRECT_URI])
            challenge, tokens = self.codes.pop(form["code"][0])
            expected = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"][0].encode()).digest())
            self.assertEqual(challenge, expected.rstrip(b"=").decode())
            self.event_tokens.add(tokens["access_token"])
            if tokens.get("refresh_token"):
                self.refresh_tokens.add(tokens["refresh_token"])
            return httpx.Response(200, json=tokens)
        if url == google.JWKS_URL:
            return httpx.Response(200, json=self.jwks)
        if url == google.CALENDAR_LIST_URL:
            self.assertIn(request.headers["authorization"], {f"Bearer {token}" for token in self.event_tokens})
            self.assertEqual(request.url.params["minAccessRole"], "reader")
            if not request.url.params.get("pageToken"):
                return httpx.Response(200, json={"nextPageToken": "more", "items": [
                    {"id": CALENDAR_ID, "primary": True, "summary": "Личный", "timeZone": "Europe/Moscow"},
                ]})
            return httpx.Response(200, json={"items": [
                {"id": "other@example.invalid", "summaryOverride": "Общий"},
            ]})
        if url == EVENTS_URL:
            self.assertIn(request.headers["authorization"], {f"Bearer {token}" for token in self.event_tokens})
            self.assertEqual(request.url.params["maxResults"], "250")
            self.assertEqual(request.url.params["singleEvents"], "true")
            self.assertEqual(request.url.params["orderBy"], "startTime")
            if self.events_status != 200:
                return httpx.Response(self.events_status, json={})
            first = {"id": "1", "summary": "Личный экзамен", "description": "сверх необходимого",
                     "start": {"dateTime": "2027-01-16T09:00:00+03:00"},
                     "end": {"dateTime": "2027-01-16T10:00:00+03:00"}}
            if self.events_version == 2:
                return httpx.Response(200, json={"items": [{"id": "1", "status": "cancelled"}]})
            if self.events_version == 3:
                return httpx.Response(200, json={"items": [{**first, "end": {"dateTime": "not-a-time"}}]})
            if not request.url.params.get("pageToken"):
                return httpx.Response(200, json={"nextPageToken": "nextpage", "items": [first]})
            return httpx.Response(200, json={"items": [first,
                {"id": "2", "start": {"date": "2027-01-17"}, "end": {"date": "2027-01-18"}},
                {"id": "3", "status": "cancelled"},
                {"id": "repeat-instance", "start": {"dateTime": "2027-11-06T09:00:00", "timeZone": "America/New_York"},
                 "end": {"dateTime": "2027-11-06T10:00:00", "timeZone": "America/New_York"}},
            ]})
        self.fail(f"Unexpected provider request: {request.url}")

    def start(self, purpose, headers=None):
        response = self.client.post(f"/google/{purpose}/start", headers=headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        data = response.json()
        uri = urlsplit(data["authorization_url"])
        self.assertEqual(f"{uri.scheme}://{uri.netloc}{uri.path}", google.AUTHORIZE_URL)
        params = {key: value[0] for key, value in parse_qs(uri.query).items()}
        self.assertEqual(data["state"], params["state"])
        self.assertNotIn(data["browser_secret"], data["authorization_url"])
        self.assertEqual(params["code_challenge_method"], "S256")
        self.assertEqual(params["scope"], "openid email" if purpose != "calendar" else
                         f"openid email {google.CALENDAR_LIST_SCOPE} {google.CALENDAR_SCOPE}")
        self.assertEqual(params["access_type"], "offline" if purpose == "calendar" else "online")
        self.assertEqual(params["include_granted_scopes"], "false")
        self.assertEqual(params["prompt"], "consent select_account" if purpose == "calendar" else "select_account")
        return {"state": data["state"], "browser_secret": data["browser_secret"]}, params

    def provider_code(self, flow, subject="google-owner", claims=None, scope=None, key=None, expires=3600,
                      refresh="fixture-offline-refresh"):
        proof, params = flow
        now = int(time.time())
        identity = {
            "iss": "https://accounts.google.com", "aud": self.config.GOOGLE_OAUTH_CLIENT_ID,
            "sub": subject, "nonce": params["nonce"], "iat": now, "exp": now + 3600,
            "email": "same@example.invalid", "email_verified": True,
        }
        identity.update(claims or {})
        code = f"fixture-{params['state']}"
        self.codes[code] = params["code_challenge"], {
            "id_token": jwt.encode(identity, key or self.provider_key, algorithm="RS256", headers={"kid": "offline-key"}),
            "access_token": f"access-{subject}-{code}", "expires_in": expires,
            "token_type": "Bearer", "scope": params["scope"] if scope is None else scope,
            "refresh_token": refresh,
        }
        return {**proof, "code": code}

    def finish(self, purpose, body, headers=None):
        return self.client.post(f"/google/{purpose}/finish", headers=headers, json=body)

    def link(self):
        result = self.finish("link", self.provider_code(self.start("link", self.owner)), self.owner)
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.json(), {"linked": True})

    def calendar(self, **kwargs):
        body = self.provider_code(self.start("calendar", self.owner), **kwargs)
        return self.finish("calendar", body, self.owner)

    def status(self):
        return self.client.get("/google/status", headers=self.owner).json()

    def choose(self, calendar_id=CALENDAR_ID, headers=None):
        return self.client.put("/google/calendar/selection", headers=headers or self.owner, json={"calendar_id": calendar_id})

    def sync(self):
        return self.client.post("/google/calendar/sync", headers=self.owner)

    def read_events(self):
        return self.client.get("/google/events", headers=self.owner)

    def test_opt_in_link_and_sign_in_without_calendar_or_registration(self):
        self.assertEqual(self.client.post("/google/link/start").status_code, 401)
        self.assertEqual(self.client.post("/google/calendar/start", headers=self.owner).status_code, 409)
        result = self.finish("login", self.provider_code(self.start("login")))
        self.assertEqual(result.status_code, 403)
        with self.sessions() as db:
            self.assertEqual(db.query(User).count(), 2)
        self.link()
        self.assertEqual(self.status()["calendar"], "disconnected")
        self.assertEqual(self.client.get("/google/events", headers=self.owner).status_code, 409)
        self.assertEqual(self.client.post("/google/link/start", headers=self.owner).status_code, 409)
        other = self.start("link", self.other)
        self.assertEqual(self.finish("link", self.provider_code(other), self.other).status_code, 409)
        result = self.finish("login", self.provider_code(self.start("login")))
        self.assertEqual(result.status_code, 200, result.text)
        self.assertEqual(result.headers["cache-control"], "no-store")
        self.assertEqual(decode_token(result.json()["access_token"])["sub"], "owner")
        # Exactly the same verified email from a different subject is not a sign-in.
        result = self.finish("login", self.provider_code(self.start("login"), subject="different-sub"))
        self.assertEqual(result.status_code, 403)
        self.assertEqual(self.client.delete("/google/link", headers=self.owner).status_code, 204)
        self.assertEqual(self.finish("login", self.provider_code(self.start("login"))).status_code, 403)

    def test_state_purpose_lms_owner_browser_proof_expiry_and_replay(self):
        flow = self.start("link", self.owner)
        body = self.provider_code(flow)
        self.assertEqual(self.finish("link", body).status_code, 401)
        self.assertEqual(self.finish("link", body, self.other).status_code, 400)
        self.assertEqual(self.finish("login", body).status_code, 400)
        self.assertEqual(self.finish("link", {**body, "state": "s" * 43}, self.owner).status_code, 400)
        self.assertEqual(self.finish("link", {**body, "browser_secret": "b" * 43}, self.owner).status_code, 400)
        self.assertEqual(self.requests, [])
        self.assertEqual(self.finish("link", body, self.owner).status_code, 200)
        self.assertEqual(self.finish("link", body, self.owner).status_code, 400)
        expired = self.provider_code(self.start("login"))
        self.clock += google.FLOW_TTL
        self.assertEqual(self.finish("login", expired).status_code, 400)
        self.assertEqual(len(self.requests), 2)

    def test_callback_hides_parameters_from_frontend_requests_and_cancellation_is_one_time(self):
        proof, _ = self.start("login")
        response = self.client.get("/google/callback", params={
            "state": proof["state"], "code": "fixture/+=&", "next": "https://external.invalid",
        }, follow_redirects=False)
        location = urlsplit(response.headers["location"])
        self.assertEqual(response.status_code, 303)
        self.assertEqual(location.path, "/google/oauth/callback")
        self.assertFalse(location.netloc or location.query)
        self.assertEqual(parse_qs(location.fragment), {"state": [proof["state"]], "code": ["fixture/+=&"]})
        self.assertEqual(response.headers["referrer-policy"], "no-referrer")
        response = self.client.get("/google/callback", params={
            "state": proof["state"], "error": "access_denied", "error_description": "not relayed",
        }, follow_redirects=False)
        args = parse_qs(urlsplit(response.headers["location"]).fragment)
        self.assertEqual(args, {"state": [proof["state"]], "cancelled": ["true"]})
        cancelled = {**proof, "cancelled": True}
        self.assertEqual(self.finish("login", cancelled).status_code, 400)
        self.assertIn("не был начат", self.finish("login", cancelled).json()["detail"])
        self.assertEqual(self.requests, [])

    def test_oidc_rejects_bad_claims_and_signature(self):
        for claims, key in (
            ({"nonce": "another-nonce"}, None),
            ({"aud": "another-client"}, None),
            ({"iss": "https://untrusted.invalid"}, None),
            ({"azp": "another-client"}, None),
            ({"aud": [self.config.GOOGLE_OAUTH_CLIENT_ID, "another-client"]}, None),
            ({"exp": 1}, None),
            ({"email_verified": False}, None),
            ({"email_verified": "true"}, None),
            ({"email_verified": None}, None),
            ({"email": ""}, None),
            ({}, self.wrong_key),
        ):
            with self.subTest(claims=claims, bad_signature=key is not None):
                data = self.provider_code(self.start("link", self.owner), claims=claims, key=key)
                self.assertEqual(self.finish("link", data, self.owner).status_code, 502)
                self.assertFalse(self.status()["linked"])

    def test_calendar_requires_separate_consent_and_refreshes_expired_access_token(self):
        self.link()
        self.assertEqual(self.calendar(subject="another-account").status_code, 409)
        self.assertEqual(self.calendar(scope="openid").status_code, 403)
        self.assertEqual(self.calendar(scope=f"openid {google.CALENDAR_SCOPE}").status_code, 403)
        self.assertEqual(self.calendar(scope=f"openid {google.CALENDAR_LIST_SCOPE} {google.CALENDAR_SCOPE} write-scope").status_code, 403)
        self.assertEqual(self.calendar(refresh=None).status_code, 409)
        self.assertEqual(self.calendar(expires=60).status_code, 200)
        with self.sessions() as db:
            link = db.query(google.GoogleLink).one()
            self.assertNotIn("access-google", link.calendar_token)
            self.assertNotIn("fixture-offline-refresh", link.calendar_refresh_token)
            self.assertEqual(Fernet(self.config.GOOGLE_CALENDAR_TOKEN_KEY).decrypt(link.calendar_refresh_token.encode()),
                             b"fixture-offline-refresh")
        self.assertEqual(self.client.get("/google/events").status_code, 401)
        self.assertEqual(self.client.get("/google/events?user_id=1", headers=self.other).status_code, 409)
        self.assertEqual(self.choose(headers=self.other).status_code, 409)
        self.assertEqual(self.choose("not-in-own-list").status_code, 404)
        self.assertEqual(self.sync().status_code, 409)
        self.assertEqual(self.requests.count(("GET", EVENTS_URL)), 0)
        result = self.client.get("/google/calendar/list", headers=self.owner).json()["calendars"]
        self.assertEqual([(item["title"], item["time_zone"]) for item in result], [
            ("Личный", "Europe/Moscow"), ("Общий", None),
        ])
        self.assertEqual(self.choose().status_code, 204)
        self.assertEqual(self.status()["calendar_id"], CALENDAR_ID)
        self.assertIsNone(self.status()["last_synced_at"])
        exchanges = self.requests.count(("POST", google.TOKEN_URL))
        self.clock += 61
        self.assertEqual(self.sync().json()["event_count"], 3)
        self.assertEqual(self.requests.count(("POST", google.TOKEN_URL)), exchanges + 1)
        self.assertEqual(self.status()["calendar"], "connected")
        response = self.read_events()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.headers["cache-control"], "no-store")
        events = response.json()["events"]
        self.assertEqual(events[0]["title"], "Личный экзамен")
        self.assertNotIn("description", events[0])
        self.assertTrue(events[1]["all_day"])
        self.assertEqual(events[1]["end"], "2027-01-18")
        self.assertEqual(events[2]["start"], "2027-11-06T09:00:00-04:00")
        self.assertEqual(len(events), 3)
        self.assertEqual(self.requests.count(("GET", EVENTS_URL)), 2)
        self.assertEqual(self.choose().status_code, 204)
        self.assertEqual(len(self.read_events().json()["events"]), 3)
        self.assertEqual(self.choose("other@example.invalid").status_code, 204)
        self.assertEqual(self.read_events().json()["events"], [])
        self.assertIsNone(self.status()["last_synced_at"])

    def test_provider_revocation_and_disconnect_preserve_google_sign_in(self):
        self.link()
        self.assertEqual(self.calendar().status_code, 200)
        self.assertEqual(self.choose().status_code, 204)
        self.assertEqual(self.sync().status_code, 200)
        self.events_status = 401
        self.refresh_status = 400
        result = self.sync()
        self.assertEqual(result.status_code, 409)
        self.assertEqual(self.status()["calendar"], "reauth_required")
        self.assertIsNone(self.status()["calendar_id"])
        self.assertEqual(self.read_events().status_code, 409)
        with self.sessions() as db:
            row = db.query(google.GoogleLink).one()
            self.assertIsNone(row.calendar_token)
            self.assertIsNone(row.calendar_refresh_token)
            self.assertIsNone(row.calendar_events)
        pending = self.provider_code(self.start("calendar", self.owner))
        self.assertEqual(self.client.delete("/google/calendar", headers=self.owner).status_code, 204)
        self.assertEqual(self.status()["calendar"], "disconnected")
        self.assertEqual(self.finish("calendar", pending, self.owner).status_code, 400)
        self.assertEqual(self.finish("login", self.provider_code(self.start("login"))).status_code, 200)

    def test_repeated_periodic_sync_replaces_snapshot_and_failures_preserve_last_success(self):
        self.link()
        self.assertEqual(self.calendar().status_code, 200)
        self.assertEqual(self.choose().status_code, 204)
        first = self.sync().json()
        self.assertEqual(first, self.sync().json())
        with patch.object(google, "SessionLocal", self.sessions):
            requests = len(self.requests)
            google.sync_due()
            self.assertEqual(len(self.requests), requests)
            self.clock += google.SYNC_INTERVAL
            self.events_version = 3
            google.sync_due()
            self.assertEqual(self.status()["last_synced_at"], first["last_synced_at"])
            self.assertIn("Некорректное время", self.status()["sync_error"])
            self.assertEqual(len(self.read_events().json()["events"]), 3)
            requests = len(self.requests)
            google.sync_due()
            self.assertEqual(len(self.requests), requests)
            self.clock += google.RETRY_INTERVAL
            self.events_version = 2
            google.sync_due()
        self.assertIsNone(self.status()["sync_error"])
        self.assertNotEqual(self.status()["last_synced_at"], first["last_synced_at"])
        self.assertEqual(self.read_events().json()["events"], [])

    def test_disconnect_fences_an_in_flight_sync(self):
        self.link()
        self.assertEqual(self.calendar().status_code, 200)
        self.assertEqual(self.choose().status_code, 204)

        original = self.provider_response

        def disconnected(request):
            response = original(request)
            if str(request.url).startswith(EVENTS_URL):
                self.assertEqual(self.client.delete("/google/calendar", headers=self.owner).status_code, 204)
                self.assertTrue(response.json().get("nextPageToken"))
            return response

        with patch.object(self, "provider_response", disconnected):
            self.assertEqual(self.sync().status_code, 409)
        self.assertEqual(self.requests.count(("GET", EVENTS_URL)), 1)
        self.assertEqual(self.status()["calendar"], "disconnected")
        self.assertEqual(self.read_events().status_code, 409)

    def test_inactive_user_and_reused_id_do_not_inherit_google_data(self):
        self.link()
        self.assertEqual(self.calendar().status_code, 200)
        self.assertEqual(self.choose().status_code, 204)
        self.assertEqual(self.sync().status_code, 200)
        self.start("calendar", self.owner)
        with self.sessions.begin() as db:
            owner_id = db.query(User).filter_by(username="owner").one().id
            db.get(User, owner_id).is_active = False
        self.assertEqual(self.read_events().status_code, 401)
        self.assertEqual(self.client.get("/google/status", headers=self.owner).status_code, 401)
        with self.sessions.begin() as db:
            db.delete(db.get(User, owner_id))
        with self.sessions.begin() as db:
            self.assertIsNone(db.get(google.GoogleLink, owner_id))
            self.assertEqual(db.query(google.GoogleFlow).filter_by(user_id=owner_id).count(), 0)
            db.add(User(id=owner_id, username="replacement", hashed_password="unused"))
        self.assertEqual(self.client.get("/google/events", headers=self.auth("replacement")).status_code, 409)
        self.assertEqual(self.finish("login", self.provider_code(self.start("login"))).status_code, 403)

    def test_disabled_or_misconfigured_is_fail_closed(self):
        self.config.GOOGLE_OAUTH_REDIRECT_URI = "http://lms.example/api/google/callback"
        self.assertEqual(self.client.get("/google/config").json(), {"enabled": False})
        self.assertEqual(self.client.post("/google/login/start").status_code, 503)
        self.config.GOOGLE_OAUTH_REDIRECT_URI = "https://lms.example/api/google/callback"
        self.config.GOOGLE_CALENDAR_TOKEN_KEY = "malformed-fixture-key"
        self.assertEqual(self.client.get("/google/config").json(), {"enabled": True})
        self.assertEqual(self.client.post("/google/calendar/start", headers=self.owner).status_code, 503)
        self.config.GOOGLE_OAUTH_ENABLED = False
        self.assertEqual(self.status()["calendar_enabled"], False)
        self.assertEqual(self.client.delete("/google/link", headers=self.owner).status_code, 204)
        self.assertEqual(self.requests, [])
