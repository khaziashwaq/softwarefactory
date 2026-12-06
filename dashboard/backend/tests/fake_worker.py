import json
import sys
from uuid import uuid4


def emit(event):
    print(json.dumps(event), flush=True)


request = json.loads(sys.stdin.readline())
state = {
    "status": "running", "repos": {}, "context": [{"content": "not stored"}],
    "ticketKey": "TEST-1", "ticket": "Test workflow", "spec": None,
    "readiness": None, "risk": None, "round": 0, "maxRounds": 3,
    "findings": [], "e2e": None, "log": [], "timings": [],
}
emit({"type": "state", "state": state})
for kind in ("authorize", "publish_approval"):
    approval = {"id": str(uuid4()), "kind": kind}
    if kind == "authorize":
        approval.update(ticketKey="TEST-1", tier="low", reasons=[], readiness=None,
                        spec={"summary": "Test change", "acceptanceCriteria": ["Test passes"],
                              "testPlan": [], "contract": "",
                              "repoPlans": [{"repo": "test", "summary": "Update test", "plannedFiles": ["test.ts"], "testPlan": []}]})
    else:
        approval["repos"] = [{"repo": "test", "branch": "agent/test", "title": "Test change", "changedFiles": ["test.ts"]}]
    emit({"type": "approval", "approval": approval})
    line = sys.stdin.readline()
    if not line:
        sys.exit(1)
    decision = json.loads(line)
    if decision["approvalId"] != approval["id"]:
        sys.exit(2)
    if not decision["approved"]:
        state["status"] = "rejected" if kind == "authorize" else "ready_for_review"
        break
    emit({"type": "stage", "stage": "code" if kind == "authorize" else "publish"})
else:
    state["status"] = "published"
emit({"type": "completed", "state": state})
