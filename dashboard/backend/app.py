import asyncio
import json
import logging
import os
import shutil
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("DASHBOARD_DATA_DIR", str(ROOT / "dashboard" / "data")))
ORIGINS = ["http://127.0.0.1:5173", "http://localhost:5173",
           "http://127.0.0.1:8787", "http://localhost:8787"]
ACTIVE = {"starting", "running", "awaiting_approval"}
logger = logging.getLogger("softwarefactory.dashboard")


def now():
    return datetime.now(timezone.utc).isoformat()


class TextTicket(BaseModel):
    kind: Literal["text"]
    text: str = Field(min_length=1, max_length=40000)


class JiraTicket(BaseModel):
    kind: Literal["jira"]
    key: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9_]*-\d+$")


class GitHubTicket(BaseModel):
    kind: Literal["github"]
    number: str = Field(pattern=r"^[1-9]\d*$")


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    repos: list[str] = Field(min_length=1, max_length=5)
    ticket: Annotated[TextTicket | JiraTicket | GitHubTicket, Field(discriminator="kind")]
    provider: Literal["copilot", "claude"] = "copilot"
    model: str | None = Field(default=None, max_length=200)
    profile: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]+$")
    maxRounds: int = Field(default=3, ge=0, le=20, strict=True)
    skipE2e: StrictBool = False
    atlassian: StrictBool = True


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    approvalId: UUID
    approved: StrictBool


class RunManager:
    def __init__(self, data_dir: Path, command: list[str] | None = None):
        self.data_dir = data_dir
        node = shutil.which("node") or "node"
        self.command = command or [node, "--import", "tsx", str(ROOT / "agent-workflow" / "src" / "dashboard" / "worker.ts")]
        self.runs: dict[str, dict] = {}
        self.processes: dict[str, asyncio.subprocess.Process] = {}
        self.tasks: dict[str, asyncio.Task] = {}
        self.locks: dict[str, asyncio.Lock] = {}

    def load(self):
        self.data_dir.mkdir(parents=True, exist_ok=True)
        for file in self.data_dir.glob("*.json"):
            record = json.loads(file.read_text(encoding="utf-8"))
            run_id = str(UUID(record["id"]))
            self.runs[run_id] = record
            self.locks[run_id] = asyncio.Lock()
            if record["status"] in ACTIVE:
                record.update(status="interrupted", approval=None,
                              error="Backend restarted while this run was active. Inspect its worktree before submitting a new run; it will not be replayed automatically.")
                self.save(run_id)

    def save(self, run_id: str):
        record = self.runs[run_id]
        record["updatedAt"] = now()
        record["revision"] = record.get("revision", 0) + 1
        file = self.data_dir / f"{run_id}.json"
        temporary = file.with_suffix(".tmp")
        temporary.write_text(json.dumps(record, ensure_ascii=True), encoding="utf-8")
        temporary.replace(file)

    def get(self, run_id: str):
        if run_id not in self.runs:
            raise HTTPException(404, "Run not found")
        return self.runs[run_id]

    async def create(self, request: RunRequest):
        if any(not repo.strip() for repo in request.repos):
            raise HTTPException(422, "Repository paths cannot be blank")
        if request.profile and len(request.repos) != 1:
            raise HTTPException(422, "Select a profile only for a single repository")
        if request.provider == "claude" and not os.environ.get("ANTHROPIC_API_KEY"):
            raise HTTPException(422, "Claude requires ANTHROPIC_API_KEY in the backend environment")
        run_id = str(uuid4())
        self.runs[run_id] = {
            "id": run_id, "request": request.model_dump(exclude_none=True),
            "createdAt": now(), "updatedAt": now(), "status": "starting",
            "stage": "starting", "state": None, "approval": None,
            "decisions": [], "diagnostics": [], "signInUrl": None, "error": None,
        }
        self.locks[run_id] = asyncio.Lock()
        self.save(run_id)
        self.tasks[run_id] = asyncio.create_task(self.execute(run_id))
        return self.runs[run_id]

    def apply_event(self, run_id: str, event: dict):
        record = self.runs[run_id]
        kind = event.get("type")
        if kind == "stage":
            if not isinstance(event.get("stage"), str):
                raise ValueError("Worker stage must be a string")
            record.update(stage=event["stage"], status="running", approval=None)
        elif kind in {"state", "completed"}:
            state = event.get("state")
            if not isinstance(state, dict):
                raise ValueError("Worker state must be an object")
            # History needs evidence, not full source diffs or external document contents.
            state = {key: value for key, value in state.items() if key not in {"context", "__interrupt__"}}
            state["repos"] = {
                name: {key: value for key, value in repo.items() if key != "diff"}
                for name, repo in state.get("repos", {}).items()
            }
            record["state"] = state
            if kind == "completed":
                status = state.get("status")
                if status not in {"published", "ready_for_review", "rejected", "needs_human"}:
                    raise ValueError("Worker completed without a terminal workflow status")
                record.update(status=status, stage="finished", approval=None, signInUrl=None)
        elif kind == "approval":
            approval = event.get("approval")
            if not isinstance(approval, dict) or approval.get("kind") not in {"authorize", "publish_approval"}:
                raise ValueError("Worker approval is invalid")
            UUID(approval["id"])
            record.update(status="awaiting_approval", approval=approval)
        elif kind == "sign_in":
            url = event.get("url")
            if not isinstance(url, str) or not url.startswith("https://"):
                raise ValueError("Worker sign-in URL must use HTTPS")
            record["signInUrl"] = url
        elif kind in {"error", "protocol_error"}:
            record.update(status="failed", approval=None, error=str(event.get("message", "Worker error")))
        else:
            raise ValueError(f"Unknown worker event: {kind}")
        self.save(run_id)

    async def diagnostics(self, run_id: str, stream: asyncio.StreamReader):
        while line := await stream.readline():
            record = self.runs[run_id]
            record["diagnostics"] = (record["diagnostics"] + [line.decode("utf-8", errors="replace").rstrip()])[-100:]
            self.save(run_id)

    async def stop_process(self, process: asyncio.subprocess.Process):
        if process.returncode is not None:
            return
        if sys.platform == "win32":
            # Kill only this worker's process tree, including SDK and shell children.
            killer = await asyncio.create_subprocess_exec(
                "taskkill", "/PID", str(process.pid), "/T", "/F",
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
            )
            _, error = await killer.communicate()
            if killer.returncode and process.returncode is None:
                logger.warning("Could not stop worker %s: %s", process.pid, error.decode(errors="replace"))
                process.kill()
        else:
            import signal
            try:
                os.killpg(process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
        try:
            await asyncio.wait_for(process.wait(), timeout=5)
        except TimeoutError:
            process.kill()
            await process.wait()

    async def execute(self, run_id: str):
        process = None
        diagnostics_task = None
        try:
            process = await asyncio.create_subprocess_exec(
                *self.command, cwd=ROOT / "agent-workflow",
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE, limit=8 * 1024 * 1024,
                start_new_session=sys.platform != "win32",
            )
            self.processes[run_id] = process
            record = self.runs[run_id]
            process.stdin.write((json.dumps({"type": "start", "runId": run_id, **record["request"]}) + "\n").encode())
            await process.stdin.drain()
            diagnostics_task = asyncio.create_task(self.diagnostics(run_id, process.stderr))
            while line := await process.stdout.readline():
                event = json.loads(line)
                if not isinstance(event, dict):
                    raise ValueError("Worker event must be an object")
                self.apply_event(run_id, event)
            code = await process.wait()
            await diagnostics_task
            if code != 0 or record["status"] in ACTIVE:
                record.update(status="failed", approval=None, error=record["error"] or f"Worker exited with code {code} without completing the run.")
                self.save(run_id)
        except asyncio.CancelledError:
            raise
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, asyncio.LimitOverrunError) as error:
            logger.exception("Run %s failed", run_id)
            self.runs[run_id].update(status="failed", approval=None, error=str(error))
            self.save(run_id)
        finally:
            if process is not None:
                await self.stop_process(process)
            if diagnostics_task is not None and not diagnostics_task.done():
                diagnostics_task.cancel()
                await asyncio.gather(diagnostics_task, return_exceptions=True)
            self.processes.pop(run_id, None)

    async def decide(self, run_id: str, decision: Decision):
        record = self.get(run_id)
        async with self.locks[run_id]:
            pending = record["approval"]
            process = self.processes.get(run_id)
            if record["status"] != "awaiting_approval" or not pending or pending["id"] != str(decision.approvalId):
                raise HTTPException(409, "This approval is no longer pending. Refresh the run.")
            if process is None or process.returncode is not None:
                raise HTTPException(409, "The worker is no longer running")
            record["decisions"].append({
                "approvalId": pending["id"], "kind": pending["kind"],
                "approved": decision.approved, "at": now(), "actor": "local user",
            })
            record.update(status="running", approval=None, signInUrl=None)
            self.save(run_id)
            try:
                process.stdin.write((json.dumps({"type": "decision", **decision.model_dump(mode="json")}) + "\n").encode())
                await process.stdin.drain()
            except (BrokenPipeError, ConnectionResetError) as error:
                logger.exception("Approval delivery failed for %s", run_id)
                record.update(status="failed", error="Could not deliver approval to the worker")
                self.save(run_id)
                raise HTTPException(409, record["error"]) from error
        return record

    async def shutdown(self):
        for task in self.tasks.values():
            if not task.done():
                task.cancel()
        await asyncio.gather(*self.tasks.values(), return_exceptions=True)
        for run_id, record in self.runs.items():
            if record["status"] in ACTIVE:
                record.update(status="interrupted", approval=None, error="Backend stopped. Inspect the worktree before starting a new run.")
                self.save(run_id)


def create_app(manager: RunManager | None = None):
    manager = manager or RunManager(DATA_DIR)

    @asynccontextmanager
    async def lifespan(_app):
        manager.load()
        try:
            yield
        finally:
            await manager.shutdown()

    app = FastAPI(title="Software Factory Dashboard", lifespan=lifespan)
    app.state.manager = manager
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
    app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET", "POST"], allow_headers=["Content-Type"])

    @app.middleware("http")
    async def local_origin(request: Request, call_next):
        origin = request.headers.get("origin")
        if origin and origin not in ORIGINS:
            return JSONResponse({"detail": "Dashboard only accepts requests from its local UI"}, status_code=403)
        if request.method == "POST" and request.headers.get("content-type", "").split(";")[0] != "application/json":
            return JSONResponse({"detail": "Use application/json"}, status_code=415)
        return await call_next(request)

    @app.get("/api/health")
    async def health():
        return {"status": "ok", "claudeConfigured": bool(os.environ.get("ANTHROPIC_API_KEY"))}

    @app.get("/api/runs")
    async def runs():
        return [{key: record[key] for key in ("id", "request", "createdAt", "updatedAt", "revision", "status", "stage")}
                for record in sorted(manager.runs.values(), key=lambda item: item["createdAt"], reverse=True)]

    @app.post("/api/runs", status_code=202)
    async def submit(request: RunRequest):
        return await manager.create(request)

    @app.get("/api/runs/{run_id}")
    async def detail(run_id: UUID):
        return manager.get(str(run_id))

    @app.post("/api/runs/{run_id}/approval")
    async def approval(run_id: UUID, decision: Decision):
        return await manager.decide(str(run_id), decision)

    return app


app = create_app()
