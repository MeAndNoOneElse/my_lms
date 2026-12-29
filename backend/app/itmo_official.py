"""Local preflight for an official ITMO adapter; no provider requests."""

from urllib.parse import urlsplit

from app.config import settings

DISCOVERY_URL = "https://id.itmo.ru/auth/realms/itmo/.well-known/openid-configuration"


def redirect_uri_status(value: str) -> str:
    if not value:
        return "missing"
    if any(character.isspace() or ord(character) < 32 for character in value) or any(
        character in value for character in "\\*?#"
    ):
        return "invalid"
    try:
        uri = urlsplit(value)
        host = uri.hostname
        port = uri.port
    except ValueError:
        return "invalid"
    if not host or uri.username is not None or uri.password is not None or not uri.path:
        return "invalid"
    if uri.scheme == "https" or (
        uri.scheme == "http" and host in {"localhost", "127.0.0.1", "::1"} and port
    ):
        return "configured"
    return "invalid"


def official_preflight() -> dict:
    """Report only configuration presence/syntax; no registration or contract is inferred."""
    configuration = {
        "client_id": "configured" if settings.ITMO_OAUTH_CLIENT_ID.strip() else "missing",
        "redirect_uri": redirect_uri_status(settings.ITMO_OAUTH_REDIRECT_URI),
        "schedule_contract": "configured" if settings.ITMO_SCHEDULE_CONTRACT_REF.strip() else "missing",
        "record_book_contract": "configured" if settings.ITMO_RECORD_BOOK_CONTRACT_REF.strip() else "missing",
    }
    # References are for operator preflight only. No official resource contract
    # has been verified or implemented as an adapter in this build.
    return {
        "available": False,
        "reason": "official_contracts_unverified",
        "discovery_url": DISCOVERY_URL,
        "configuration": configuration,
    }
