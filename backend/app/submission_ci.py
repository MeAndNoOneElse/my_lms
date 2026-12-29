"""Read public CI status for a specific GitHub or GitLab submission link."""

import asyncio
import json
import re
from dataclasses import dataclass
from typing import Literal
from urllib.parse import quote

import httpx


CiStatus = Literal["not_checked", "passed", "failed", "pending", "canceled"]

_SHA = r"[0-9a-fA-F]{40}"
_NUMBER = r"[1-9][0-9]{0,9}"
_GITHUB_OWNER = r"[a-zA-Z0-9][a-zA-Z0-9-]{0,38}"
_GITHUB_REPO = r"[a-zA-Z0-9_.-]{1,100}"
_GITLAB_SEGMENT = r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}"
_GITHUB_LINK = re.compile(
    rf"https://github\.com/(?P<project>{_GITHUB_OWNER}/{_GITHUB_REPO})/"
    rf"(?:commit/(?P<sha>{_SHA})|pull/(?P<number>{_NUMBER}))/?"
)
_GITLAB_LINK = re.compile(
    rf"https://gitlab\.com/(?P<project>{_GITLAB_SEGMENT}(?:/{_GITLAB_SEGMENT})+)/-/"
    rf"(?:commit/(?P<sha>{_SHA})|merge_requests/(?P<number>{_NUMBER}))/?"
)
_RESPONSE_LIMIT = 2 * 1024 * 1024


@dataclass(frozen=True)
class CiReference:
    url: str
    project: str
    sha: str | None
    number: str | None


def parse_ci_link(link: str | None) -> CiReference | None:
    if not link or len(link) > 500:
        return None
    match = _GITHUB_LINK.fullmatch(link) or _GITLAB_LINK.fullmatch(link)
    if not match:
        return None
    project = match["project"]
    if project.rsplit("/", 1)[-1] in {".", ".."}:
        return None
    sha = match["sha"]
    return CiReference(link, project, sha.lower() if sha else None, match["number"])


async def _get_json(client: httpx.AsyncClient, url: str, **params):
    client.cookies.clear()
    async with client.stream("GET", url, params=params) as response:
        response.raise_for_status()
        if response.headers.get("content-encoding", "identity").lower() != "identity":
            raise ValueError("Unexpected CI response encoding")
        body = bytearray()
        async for chunk in response.aiter_bytes(chunk_size=65536):
            if len(body) + len(chunk) > _RESPONSE_LIMIT:
                raise ValueError("CI response too large")
            body.extend(chunk)
    return json.loads(body)


async def _github_status(client: httpx.AsyncClient, ref: CiReference) -> CiStatus:
    repo = f"https://api.github.com/repos/{ref.project}"
    sha = ref.sha
    if not sha:
        pull = await _get_json(client, f"{repo}/pulls/{ref.number}")
        sha = pull["head"]["sha"]
        if not isinstance(sha, str) or not re.fullmatch(_SHA, sha):
            return "not_checked"
    commit = f"{repo}/commits/{sha}"
    combined = await _get_json(client, f"{commit}/status", per_page=1)
    checks = await _get_json(client, f"{commit}/check-runs", per_page=100, filter="latest")
    if combined["sha"].lower() != sha.lower() or checks["total_count"] != len(checks["check_runs"]):
        return "not_checked"

    states = set()
    if combined["total_count"]:
        states.add(combined["state"])
    for check in checks["check_runs"]:
        if check["head_sha"].lower() != sha.lower():
            return "not_checked"
        state = check["conclusion"] if check["status"] == "completed" else check["status"]
        if state not in {"skipped", "neutral"}:
            states.add(state)

    if states & {"failure", "error", "timed_out", "action_required", "startup_failure", "stale"}:
        return "failed"
    if states & {"pending", "queued", "requested", "waiting", "in_progress"}:
        return "pending"
    if "cancelled" in states:
        return "canceled"
    return "passed" if states == {"success"} else "not_checked"


_GITLAB_STATUSES: dict[str, CiStatus] = {
    "success": "passed",
    "failed": "failed",
    "canceled": "canceled",
    "created": "pending",
    "waiting_for_resource": "pending",
    "preparing": "pending",
    "pending": "pending",
    "running": "pending",
    "manual": "pending",
    "scheduled": "pending",
}


async def _gitlab_status(client: httpx.AsyncClient, ref: CiReference) -> CiStatus:
    project = f"https://gitlab.com/api/v4/projects/{quote(ref.project, safe='')}"
    if ref.sha:
        pipelines = await _get_json(
            client, f"{project}/pipelines", sha=ref.sha, order_by="id", sort="desc", per_page=1,
        )
        if not pipelines or pipelines[0]["sha"].lower() != ref.sha:
            return "not_checked"
        pipeline = pipelines[0]
    else:
        merge_request = await _get_json(client, f"{project}/merge_requests/{ref.number}")
        pipeline = merge_request["head_pipeline"]
    return _GITLAB_STATUSES.get(pipeline["status"], "not_checked") if pipeline else "not_checked"


async def fetch_ci_status(link: str | None) -> CiStatus:
    ref = parse_ci_link(link)
    if not ref:
        return "not_checked"
    try:
        # Only the paths use validated identifiers. Never send credentials, use an
        # environment proxy, follow redirects, or follow URLs supplied by a provider.
        async with httpx.AsyncClient(
            trust_env=False, follow_redirects=False, timeout=3,
            headers={"Accept": "application/json", "Accept-Encoding": "identity"},
        ) as client:
            check = _github_status if ref.url.startswith("https://github.com/") else _gitlab_status
            return await asyncio.wait_for(check(client, ref), timeout=8)
    except (httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return "not_checked"
