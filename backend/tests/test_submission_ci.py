"""Offline tests for submission links and public CI lookups."""

import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI, Header, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app import submission_ci
from app.api import submissions
from app.database import Base, get_db
from app.models import Submission, SubmissionStatus, User


SHA = "1234567890abcdef" * 2 + "12345678"
GITHUB_COMMIT = f"https://github.com/octocat/example/commit/{SHA}"
GITLAB_COMMIT = f"https://gitlab.com/namespace/subgroup/example/-/commit/{SHA}"


def mock_api(handler):
    client = httpx.AsyncClient

    def offline_client(**kwargs):
        assert kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        return client(transport=httpx.MockTransport(handler), **kwargs)

    return patch.object(submission_ci.httpx, "AsyncClient", side_effect=offline_client)


def github_checks(conclusion):
    return {
        "total_count": 1,
        "check_runs": [{
            "head_sha": SHA,
            "status": "completed" if conclusion else "in_progress",
            "conclusion": conclusion,
        }],
    }


class PublicCiTests(unittest.IsolatedAsyncioTestCase):
    async def test_unrecognized_links_never_open_a_client(self):
        links = (
            None,
            "https://github.com/octocat/example",
            "https://github.com/octocat/example/commit/abcdef0",
            "https://github.com/octocat/example/commit/main",
            "https://github.com/octocat/example/pull/0",
            "https://github.com:443/octocat/example/pull/1",
            "https://github.com.evil.local/octocat/example/pull/1",
            "https://github.com@127.0.0.1/octocat/example/pull/1",
            "https://token@github.com/octocat/example/pull/1",
            "https://gitlab.com/octocat/../example/-/merge_requests/1",
            "https://gitlab.com/octocat/%2e%2e/example/-/merge_requests/1",
            "https://gitlab.com/octocat/example/-/merge_requests/1?token=example",
            "https://gitlab.com/octocat/example/-/merge_requests/1#note",
            "https://gitlab.com/octocat/example/-/merge_requests/1\n",
            "https://gitlab.com\\@localhost/octocat/example/-/merge_requests/1",
            "http://github.com/octocat/example/pull/1",
        )
        with patch.object(submission_ci.httpx, "AsyncClient", side_effect=AssertionError("unexpected network")):
            for link in links:
                with self.subTest(link=link):
                    self.assertIsNone(submission_ci.parse_ci_link(link))
                    self.assertEqual(await submission_ci.fetch_ci_status(link), "not_checked")

    async def test_github_commit_uses_both_statuses_and_check_runs(self):
        requests = []
        base = f"https://api.github.com/repos/octocat/example/commits/{SHA}"

        def handler(request):
            self.assertEqual(request.method, "GET")
            self.assertNotIn("authorization", request.headers)
            self.assertNotIn("cookie", request.headers)
            requests.append(str(request.url))
            if request.url.path.endswith("/status"):
                return httpx.Response(
                    200, json={"sha": SHA, "state": "pending", "total_count": 0},
                    headers={"Set-Cookie": "fixture=ignored; Path=/"},
                )
            return httpx.Response(200, json=github_checks("success"))

        with mock_api(handler):
            self.assertEqual(await submission_ci.fetch_ci_status(GITHUB_COMMIT), "passed")
        self.assertEqual(requests, [f"{base}/status?per_page=1", f"{base}/check-runs?per_page=100&filter=latest"])

    async def test_github_pull_checks_its_validated_head(self):
        requests = []

        def handler(request):
            requests.append(request.url.path)
            if request.url.path.endswith("/pulls/42"):
                return httpx.Response(200, json={"head": {"sha": SHA}, "url": "http://127.0.0.1/"})
            if request.url.path.endswith("/status"):
                return httpx.Response(200, json={"sha": SHA, "state": "success", "total_count": 1})
            return httpx.Response(200, json=github_checks("failure"))

        with mock_api(handler):
            self.assertEqual(
                await submission_ci.fetch_ci_status("https://github.com/octocat/example/pull/42"), "failed",
            )
        self.assertEqual(requests, [
            "/repos/octocat/example/pulls/42",
            f"/repos/octocat/example/commits/{SHA}/status",
            f"/repos/octocat/example/commits/{SHA}/check-runs",
        ])

    async def test_gitlab_supports_commit_and_nested_project_merge_request(self):
        requests = []

        def handler(request):
            self.assertEqual(request.url.host, "gitlab.com")
            self.assertNotIn("authorization", request.headers)
            requests.append(request.url.raw_path.decode())
            if request.url.path.endswith("/pipelines"):
                return httpx.Response(200, json=[{"status": "running", "sha": SHA}])
            return httpx.Response(200, json={"head_pipeline": {"status": "canceled"}})

        with mock_api(handler):
            self.assertEqual(await submission_ci.fetch_ci_status(GITLAB_COMMIT), "pending")
            self.assertEqual(await submission_ci.fetch_ci_status(
                "https://gitlab.com/namespace/subgroup/example/-/merge_requests/5/",
            ), "canceled")
        project = "/api/v4/projects/namespace%2Fsubgroup%2Fexample"
        self.assertEqual(requests, [
            f"{project}/pipelines?sha={SHA}&order_by=id&sort=desc&per_page=1",
            f"{project}/merge_requests/5",
        ])

    async def test_provider_errors_redirects_and_missing_data_stay_unchecked(self):
        for fixture in (
            httpx.Response(302, headers={"Location": "http://127.0.0.1/internal"}),
            httpx.Response(404),
            httpx.Response(429),
            httpx.Response(503),
            httpx.Response(200, json=[]),
            httpx.Response(200, json=[{"status": "success", "sha": "0" * 40}]),
            httpx.Response(200, content=b"not-json"),
            httpx.Response(200, content=b" " * (submission_ci._RESPONSE_LIMIT + 1)),
            httpx.ConnectTimeout("fixture outage"),
        ):
            requests = []

            def handler(request):
                requests.append(request)
                if isinstance(fixture, Exception):
                    raise fixture
                return fixture

            with self.subTest(fixture=fixture), mock_api(handler):
                self.assertEqual(await submission_ci.fetch_ci_status(GITLAB_COMMIT), "not_checked")
            self.assertEqual(len(requests), 1)


class SubmissionCiEndpointTests(unittest.TestCase):
    def test_get_is_offline_and_post_authorizes_without_changing_submission(self):
        engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(engine)
        sessions = sessionmaker(engine)
        with sessions.begin() as db:
            db.add(User(id=1, username="owner", hashed_password="offline-fixture"))
            db.add(Submission(
                id=1, task_id=1, user_id=1, report_text="Fixture", git_link=GITLAB_COMMIT,
                status=SubmissionStatus.DONE, final_score=123,
            ))

        def offline_db():
            with sessions() as db:
                yield db

        def current_user(x_fixture_user: int | None = Header(None)):
            if x_fixture_user is None:
                raise HTTPException(status_code=401)
            return User(id=x_fixture_user)

        app = FastAPI()
        app.include_router(submissions.router)
        app.dependency_overrides[get_db] = offline_db
        app.dependency_overrides[submissions.get_current_user] = current_user
        client = self.enterContext(TestClient(app))
        owner = {"X-Fixture-User": "1"}
        response = httpx.Response(200, json=[{"status": "success", "sha": SHA}])
        with mock_api(lambda request: response) as provider_client:
            before = client.get("/submissions/1", headers=owner).json()
            self.assertEqual(before["git_ci_url"], GITLAB_COMMIT)
            self.assertEqual(client.get("/submissions/1/ci-status", headers=owner).status_code, 405)
            self.assertEqual(client.post("/submissions/1/ci-status").status_code, 401)
            self.assertEqual(client.post("/submissions/1/ci-status", headers={"X-Fixture-User": "2"}).status_code, 403)
            provider_client.assert_not_called()
            result = client.post("/submissions/1/ci-status", headers=owner)
            self.assertEqual(result.json(), {"status": "passed"})
            self.assertEqual(result.headers["cache-control"], "no-store")
            self.assertEqual(client.get("/submissions/1", headers=owner).json(), before)
            provider_client.assert_called_once()
