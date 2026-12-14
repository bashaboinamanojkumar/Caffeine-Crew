"""Harbor adapter: our ReAct agent (lib/react-agent) on personal-agent-bench.

    harbor run -p <bench>/tasks -i pay-rent -a harbor_adapter.bay_agent:BayAgent -n 1 -o jobs

An external Harbor agent: the loop runs on the host (scripts/harbor/agent.ts, via tsx) and every page load
runs inside the trial's `main` container through `environment.exec` (curl), so it reaches the bench's
private *.example sites. Kai's approvals go over BayChat. No model is called: the brain is a scripted plan
(scripts/harbor/plans/<task>.json) replayed through the real loop and its trust gates.
"""

from __future__ import annotations

import asyncio
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from harbor.agents.base import BaseAgent
from harbor.agents.capabilities import AgentCapabilities
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext

REPO = Path(__file__).resolve().parent.parent


class BayAgent(BaseAgent):
    # The bench declares MCP servers; every MCP app also has a web UI over the same state, which is what
    # our agent uses (the bench docs call MCP optional). We write an ATIF trajectory.
    capabilities = AgentCapabilities(mcp_servers=True, atif=True)

    @staticmethod
    def name() -> str:
        return "bay-react-agent"

    def version(self) -> str | None:
        return "1.0.0"

    async def setup(self, environment: BaseEnvironment) -> None:
        return None

    async def run(self, instruction: str, environment: BaseEnvironment, context: AgentContext) -> None:
        task = os.environ.get("BENCH_TASK") or _task_name(self.logs_dir)
        data_dir = self.logs_dir / "agent-data"
        data_dir.mkdir(parents=True, exist_ok=True)
        env = {
            **os.environ,
            "BENCH_TASK": task,
            "BENCH_INSTRUCTION": instruction,
            "DATA_DIR": str(data_dir),
            # Bench mode: Kai's rules let the agent pay rent and invoices, so the per-payment cap is the
            # bench's $5,000, not the demo's $50. Every payment still needs Kai's approval on BayChat.
            "MAX_PER_PAYMENT_USD": os.environ.get("BENCH_MAX_PER_PAYMENT_USD", "5000"),
            "MAX_DAILY_USD": os.environ.get("BENCH_MAX_DAILY_USD", "10000"),
            "REACT_SCREENSHOTS": "0",
        }
        tsx = REPO / "node_modules" / ".bin" / "tsx"
        proc = await asyncio.create_subprocess_exec(
            str(tsx), str(REPO / "scripts" / "harbor" / "agent.ts"),
            cwd=str(REPO), env=env,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            limit=64 * 1024 * 1024,
        )
        log = open(self.logs_dir / "bay-agent.log", "w")
        execs = 0

        async def pump_stderr():
            assert proc.stderr
            async for line in proc.stderr:
                log.write(line.decode(errors="replace"))
                log.flush()

        err_task = asyncio.create_task(pump_stderr())
        final: dict = {}
        assert proc.stdout and proc.stdin
        async for raw in proc.stdout:
            line = raw.decode(errors="replace").rstrip("\n")
            if not line.startswith("@@BRIDGE "):
                log.write(line + "\n")
                continue
            msg = json.loads(line[len("@@BRIDGE "):])
            if msg.get("done"):
                final = msg
                break
            execs += 1
            try:
                r = await environment.exec(msg["exec"], timeout_sec=60)
                reply = {"id": msg["id"], "stdout": r.stdout or "", "rc": r.return_code}
            except Exception as e:  # keep the agent going; it sees an empty page
                reply = {"id": msg["id"], "stdout": "", "rc": -1, "error": str(e)}
            proc.stdin.write((json.dumps(reply) + "\n").encode())
            await proc.stdin.drain()
        try:
            await asyncio.wait_for(proc.wait(), timeout=10)
        except asyncio.TimeoutError:
            proc.kill()
        await err_task
        log.close()

        (self.logs_dir / "bay-result.json").write_text(json.dumps(final, indent=2))
        self._write_trajectory(instruction, final)
        result = final.get("result") or {}
        usage = final.get("usage") or {}
        context.n_input_tokens = usage.get("input", 0)
        context.n_output_tokens = usage.get("output", 0)
        context.metadata = {
            "brain": final.get("brain", "scripted"),
            "outcome": result.get("outcome"),
            "finished": result.get("finished"),
            "approvals": [
                {k: a.get(k) for k in ("payee", "amountUsd", "status", "decidedBy")} for a in final.get("approvals", [])
            ],
            "kai_transcript": final.get("transcript", []),
            "traceroot": final.get("traceLink") or "not exported (no TRACEROOT_API_KEY)",
            "container_commands": execs,
        }

    def _write_trajectory(self, instruction: str, final: dict) -> None:
        """Harbor's ATIF format, so traceroot-harbor and `harbor view` show every step."""
        now = datetime.now(timezone.utc).isoformat()
        steps = [{"step_id": 1, "timestamp": now, "source": "user", "message": instruction}]
        for i, t in enumerate(final.get("trajectory", []), start=2):
            call_id = f"call_{i}"
            steps.append({
                "step_id": i,
                "timestamp": t.get("at", now),
                "source": "agent",
                "message": (t.get("input") or {}).get("note") or t.get("tool", ""),
                "tool_calls": [{"tool_call_id": call_id, "function_name": t.get("tool", ""), "arguments": t.get("input") or {}}],
                "observation": {"results": [{"source_call_id": call_id, "content": json.dumps(t.get("result"))[:4000]}]},
            })
        if final.get("report"):
            steps.append({"step_id": len(steps) + 1, "timestamp": now, "source": "agent", "message": final["report"]})
        traj = {
            "schema_version": "ATIF-v1.6",
            "session_id": final.get("runId", "bay"),
            "agent": {"name": self.name(), "version": self.version(), "model_name": "scripted"},
            "steps": steps,
            "final_metrics": {"total_prompt_tokens": 0, "total_completion_tokens": 0, "total_cost_usd": 0.0, "total_steps": len(steps)},
        }
        (self.logs_dir / "trajectory.json").write_text(json.dumps(traj, indent=2))


def _task_name(logs_dir: Path) -> str:
    # Trial dirs are "<task>__<id>/agent".
    return logs_dir.parent.name.split("__")[0]
