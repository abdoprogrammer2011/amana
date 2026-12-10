"use client";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { OrgNodePicker, type OrgNodeOption, type OrgNodeType } from "@/components/OrgNodePicker";

type Exam = { id: string; name: string; status: string; committee_count: number; sheet_count: number };
type Committee = { id: string; name: string; org_node_id: string; expected_students: number | null; assigned_users: number };
type Account = { id: string; username: string; display_name: string; role: string; scope_node_id: string; must_change_password: boolean; committees: string[] };
type AccountRole = "observer" | "committee_head" | "control" | "grader" | "governorate_admin" | "venue_admin";
type NodeType = OrgNodeType;
type OrgNode = OrgNodeOption;
type SetupStepId = "city" | "committee" | "accounts";
type AuditEntry = { id: string; username: string | null; display_name: string | null; actor_role: string | null; action: string; committee_name: string | null; details: Record<string, unknown>; created_at: string };

const ROLE_NAMES: Record<string, string> = {
  observer: "ملاحظ",
  committee_head: "رئيس لجنة",
  control: "كنترول",
  grader: "مصحح",
  governorate_admin: "مدير محافظة",
  venue_admin: "مدير مقر اللجنة",
};
const NODE_NAMES: Record<NodeType, string> = {
  ministry: "الوزارة",
  governorate: "المحافظة",
  city: "المدينة",
  education_directorate: "الإدارة التعليمية",
  exam_venue: "مقر اللجنة",
  committee: "اللجنة",
};
const PARENT_TYPE: Partial<Record<NodeType, NodeType>> = {
  governorate: "ministry",
  city: "governorate",
  exam_venue: "city",
};

function isWithin(nodeId: string, rootId: string, nodes: OrgNode[]) {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let node: OrgNode | undefined = byId.get(nodeId);
  while (node) {
    if (node.id === rootId) return true;
    node = node.parent_id ? byId.get(node.parent_id) : undefined;
  }
  return false;
}

async function responseJson(response: Response) {
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "request_failed");
  return result;
}

export default function PlatformPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [committees, setCommittees] = useState<Committee[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [nodes, setNodes] = useState<OrgNode[]>([]);
  const [examId, setExamId] = useState("");
  const [scopeNodeId, setScopeNodeId] = useState("");
  const [activeScopeNodeId, setActiveScopeNodeId] = useState("");
  const [nodeName, setNodeName] = useState("");
  const nodeType: NodeType = "city";
  const [parentNodeId, setParentNodeId] = useState("");
  const [committeeGovernorateId, setCommitteeGovernorateId] = useState("");
  const [committeeCityId, setCommitteeCityId] = useState("");
  const [committeeVenueName, setCommitteeVenueName] = useState("");
  const [setupStep, setSetupStep] = useState<SetupStepId>("city");
  const [viewerRole, setViewerRole] = useState("");
  const [globalAdmin, setGlobalAdmin] = useState(false);
  const [examName, setExamName] = useState("");
  const [committeeName, setCommitteeName] = useState("");
  const [expectedStudents, setExpectedStudents] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<AccountRole>("observer");
  const [committeeIds, setCommitteeIds] = useState<string[]>([]);
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const orgDetailsRef = useRef<HTMLDetailsElement>(null);
  const committeeDetailsRef = useRef<HTMLDetailsElement>(null);
  const accountDetailsRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const meResponse = await fetch("/api/auth/me");
        if (!meResponse.ok) { window.location.replace("/login"); return; }
        const { user } = await meResponse.json();
        if (!["super_admin", "admin", "governorate_admin", "directorate_admin", "venue_admin"].includes(user.role)) { window.location.replace("/dashboard"); return; }
        const [examResult, nodeResult] = await Promise.all([
          responseJson(await fetch("/api/admin/exams")),
          responseJson(await fetch("/api/platform/nodes")),
        ]);
        if (!active) return;
        setViewerRole(user.role);
        setGlobalAdmin(user.role === "super_admin" || user.role === "admin");
        setActiveScopeNodeId(user.scope_node_id);
        setScopeNodeId(user.scope_node_id);
        setNodes(nodeResult.nodes);
        setExams(examResult.exams);
        if (examResult.exams[0]) setExamId(examResult.exams[0].id);
        const preferredParentType = PARENT_TYPE[nodeType];
        const preferredParent = nodeResult.nodes.find((node: OrgNode) =>
          node.node_type === preferredParentType
          && (user.role === "super_admin" || user.role === "admin" || isWithin(node.id, user.scope_node_id, nodeResult.nodes)));
        if (preferredParent) {
          setParentNodeId(preferredParent.id);
          setCommitteeGovernorateId(preferredParent.id);
        }
        const firstCity = nodeResult.nodes.find((node: OrgNode) =>
          node.node_type === "city"
          && (user.role === "super_admin" || user.role === "admin" || isWithin(node.id, user.scope_node_id, nodeResult.nodes)));
        if (firstCity) {
          setCommitteeCityId(firstCity.id);
          setCommitteeGovernorateId(firstCity.parent_id ?? "");
        }
        if (user.role === "venue_admin") {
          const scopedVenue = nodeResult.nodes.find((node: OrgNode) =>
            node.id === user.scope_node_id && node.node_type === "exam_venue");
          const scopedCity = nodeResult.nodes.find((node: OrgNode) => node.id === scopedVenue?.parent_id);
          if (scopedVenue && scopedCity) {
            setCommitteeVenueName(scopedVenue.name);
            setCommitteeCityId(scopedCity.id);
            setCommitteeGovernorateId(scopedCity.parent_id ?? "");
          }
        }
      } catch {
        if (active) setError("تعذر تحميل بيانات إدارة المنصة.");
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!examId) { setCommittees([]); setAccounts([]); return; }
    let active = true;
    (async () => {
      try {
        const suffix = `?examId=${encodeURIComponent(examId)}`;
        const [committeeResult, accountResult] = await Promise.all([
          responseJson(await fetch(`/api/platform/committees${suffix}`)),
          responseJson(await fetch(`/api/platform/users${suffix}`)),
        ]);
        const auditResult = await fetch(`/api/admin/audit${suffix}&pageSize=25`).then((response) => response.ok ? response.json() : { entries: [] }) as { entries: AuditEntry[] };
        if (!active) return;
        setCommittees(committeeResult.committees);
        setAccounts(accountResult.users);
        setAuditEntries(auditResult.entries);
      } catch {
        if (active) setError("تعذر تحميل اللجان والحسابات لهذا الامتحان.");
      }
    })();
    return () => { active = false; };
  }, [examId]);

  async function submit(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try { await action(); }
    catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      const errors: Record<string, string> = {
        exam_approved: "الامتحان معتمد ولا يمكن إضافة لجان أو حسابات جديدة إليه.",
        committee_exists: "اللجنة موجودة بالفعل.",
        node_exists: "هذا الاسم موجود بالفعل داخل النطاق الأب.",
        invalid_parent: "اختيار النطاق الأب غير مناسب لهذا المستوى.",
        invalid_committee_parent: "اختر مدينة صحيحة داخل المحافظة.",
        parent_out_of_scope: "لا يمكنك الإضافة خارج نطاقك الإداري.",
        username_exists: "اسم المستخدم مستخدم بالفعل.",
        committee_required: "اختر لجنة واحدة على الأقل لهذا الحساب.",
        committees_must_belong_to_exam_and_scope: "اللجان يجب أن تتبع الامتحان ونطاق الحساب المحددين.",
        scope_out_of_scope: "نطاق المستخدم خارج صلاحيات حسابك.",
        scope_not_found: "النطاق الإداري غير موجود.",
        role_out_of_scope: "لا يمكنك إنشاء هذا الدور ضمن صلاحياتك.",
        role_scope_type_mismatch: "نوع النطاق لا يتوافق مع الصلاحية المختارة.",
        request_failed: "تعذر تنفيذ الطلب.",
      };
      setError(errors[code] ?? "تعذر تنفيذ العملية. تحقق من البيانات وحاول مرة أخرى.");
    } finally { setBusy(false); }
  }

  async function createNode(event: React.FormEvent) {
    event.preventDefault();
    await submit(async () => {
      const result = await responseJson(await fetch("/api/platform/nodes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: nodeName, nodeType, parentId: parentNodeId }),
      }));
      setNodes((current) => [...current, result.node]);
      if (result.node.node_type === "city") {
        setCommitteeCityId(result.node.id);
        setCommitteeGovernorateId(result.node.parent_id ?? "");
      }
      setNodeName("");
      setMessage(`تمت إضافة ${NODE_NAMES[nodeType]}.`);
    });
  }

  async function createExam(event: React.FormEvent) {
    event.preventDefault();
    await submit(async () => {
      const result = await responseJson(await fetch("/api/platform/exams", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: examName }),
      }));
      setExamName("");
      setExams((current) => [{ ...result.exam, committee_count: committees.length, sheet_count: 0 }, ...current]);
      setExamId(result.exam.id);
      setMessage("تم إنشاء الامتحان.");
    });
  }

  async function createCommittee(event: React.FormEvent) {
    event.preventDefault();
    await submit(async () => {
      const result = await responseJson(await fetch("/api/platform/committees", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          examId,
          name: committeeName,
          cityNodeId: committeeCityId,
          venueName: committeeVenueName,
          expectedStudents: expectedStudents ? Number(expectedStudents) : null,
        }),
      }));
      setNodes((current) => current.some((node) => node.id === result.venueNode.id)
        ? current
        : [...current, result.venueNode]);
      setCommittees((current) => current.some((committee) => committee.id === result.committee.id)
        ? current
        : [...current, { ...result.committee, assigned_users: 0 }]);
      setExams((current) => current.map((exam) => ({ ...exam, committee_count: exam.committee_count + (result.created ? 1 : 0) })));
      setCommitteeName("");
      setExpectedStudents("");
      setCommitteeVenueName("");
      setMessage(result.created ? "تم إنشاء اللجنة." : "اللجنة موجودة بالفعل.");
    });
  }

  async function createAccount(event: React.FormEvent) {
    event.preventDefault();
    await submit(async () => {
      const result = await responseJson(await fetch("/api/platform/users", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username,
          displayName,
          role,
          examId: ["governorate_admin", "directorate_admin", "venue_admin"].includes(role) ? null : examId,
          scopeNodeId,
          committeeIds,
        }),
      }));
      setAccounts((current) => [...current, { ...result.user, committees: committeeIds.map((id) => committees.find((item) => item.id === id)?.name ?? "") }]);
      setCommittees((current) => current.map((committee) => committeeIds.includes(committee.id)
        ? { ...committee, assigned_users: committee.assigned_users + 1 }
        : committee));
      setTemporaryPassword(result.temporaryPassword);
      setUsername("");
      setDisplayName("");
      setCommitteeIds([]);
      setMessage("تم إنشاء الحساب. احفظ كلمة المرور المؤقتة الآن؛ لن تظهر مرة أخرى.");
    });
  }

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.replace("/login");
  }

  const selectedExam = exams.find((exam) => exam.id === examId);
  const committeeRole = role === "observer" || role === "committee_head";
  const regionalRole = ["governorate_admin", "directorate_admin", "venue_admin"].includes(role);
  const committeeOptions = committees.filter((committee) => scopeNodeId && isWithin(committee.org_node_id, scopeNodeId, nodes));
  const nodeTypesForViewer: NodeType[] = ["super_admin", "admin", "governorate_admin"].includes(viewerRole) ? ["city"] : [];
  const parentType = PARENT_TYPE[nodeType];
  const parentOptions = nodes.filter((node) => node.node_type === parentType
    && (globalAdmin || isWithin(node.id, activeScopeNodeId, nodes)));
  const governorateOptions = nodes.filter((node) =>
    node.node_type === "governorate"
    && (globalAdmin || isWithin(node.id, activeScopeNodeId, nodes) || (viewerRole === "venue_admin" && node.id === committeeGovernorateId)));
  const committeeCityOptions = nodes.filter((node) =>
    node.node_type === "city"
    && node.parent_id === committeeGovernorateId
    && (globalAdmin || isWithin(node.id, activeScopeNodeId, nodes) || (viewerRole === "venue_admin" && node.id === committeeCityId)));
  const accountScopeOptions = nodes.filter((node) => (globalAdmin || isWithin(node.id, activeScopeNodeId, nodes))
    && (!regionalRole || node.node_type === (role === "governorate_admin" ? "governorate" : "exam_venue")));
  const committeePickerOptions: OrgNode[] = committeeOptions.map((committee) => ({
    id: committee.id,
    name: committee.name,
    node_type: "committee",
    parent_id: nodes.find((node) => node.id === committee.org_node_id)?.parent_id ?? null,
  }));
  const committeePickerNodes = [...nodes, ...committeePickerOptions];
  const setupSteps: { id: SetupStepId; label: string; nodeType?: NodeType }[] = [
    ...(nodeTypesForViewer.length ? [{ id: "city" as const, label: "المدينة", nodeType: "city" as const }] : []),
    { id: "committee", label: "اللجنة" },
    { id: "accounts", label: "الحسابات" },
  ];
  const activeSetupStep = setupSteps.some((step) => step.id === setupStep)
    ? setupStep
    : setupSteps[0]?.id;

  function openSetupStep(stepId: SetupStepId) {
    setSetupStep(stepId);
    const nodeStep = setupSteps.find((step) => step.id === stepId)?.nodeType;
    const target = nodeStep
      ? orgDetailsRef.current
      : stepId === "committee" ? committeeDetailsRef.current : accountDetailsRef.current;
    if (nodeStep) {
      const availableParents = nodes.filter((node) =>
        node.node_type === PARENT_TYPE[nodeStep]
        && (globalAdmin || isWithin(node.id, activeScopeNodeId, nodes)),
      );
      const parent = availableParents.find((node) => node.id === parentNodeId)
        ?? availableParents[0];
      setParentNodeId(parent?.id ?? "");
    }
    if (target) {
      target.open = true;
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  return (
    <AppShell active="platform" eyebrow="النطاقات والحسابات" title="إدارة المنصة">
    <div className="space-y-5">
      <p className="text-sm text-muted">اختر الامتحان، ثم أدر لجانه وحساباته.</p>
      {error && <p role="alert" className="card text-danger">{error}</p>}
      {message && <p role="status" className="card text-success">{message}</p>}

      <section className="card platform-exam">
        <div className="platform-exam-copy">
          <span className="platform-section-kicker">الامتحان الحالي</span>
          {selectedExam
            ? <strong title={selectedExam.name}>{selectedExam.name}</strong>
            : <strong>{exams.length ? "اختر امتحانًا" : "لا توجد امتحانات"}</strong>}
          {selectedExam && <span className={`platform-exam-status ${selectedExam.status === "approved" ? "is-approved" : ""}`}>
            {selectedExam.status === "approved" ? "معتمد" : "مفتوح"}
          </span>}
        </div>
        {exams.length > 0 ? <div className="platform-exam-select">
          <label className="label" htmlFor="active-exam">تغيير الامتحان</label>
          <select id="active-exam" className="field" value={examId} onChange={(event) => { setExamId(event.target.value); setCommitteeIds([]); }}>
            {exams.map((exam) => <option key={exam.id} value={exam.id}>{exam.name}</option>)}
          </select>
        </div> : <p className="text-sm text-muted">أنشئ امتحانًا للبدء بإضافة اللجان والحسابات.</p>}
        {selectedExam && <div className="platform-exam-counts" aria-label="ملخص الامتحان">
          <span><strong>{selectedExam.committee_count}</strong> لجنة</span>
          <span><strong>{selectedExam.sheet_count}</strong> ورقة</span>
        </div>}
      </section>
      {!globalAdmin && <div className="platform-scope-note">
        <span>نطاقك الإداري</span>
        <strong>{nodes.find((node) => node.id === activeScopeNodeId)?.name ?? "جارٍ التحميل"}</strong>
      </div>}

      {setupSteps.length > 0 && <section className="card platform-setup">
        <div>
          <h2 className="text-lg font-bold">خطوات إعداد المنصة</h2>
          <p className="mt-1 text-sm text-muted">أضف المدن داخل المحافظات، ثم أنشئ مقر اللجنة مع اللجنة وحساباتها.</p>
        </div>
        <ol className="platform-setup-steps" aria-label="تسلسل إنشاء النطاقات والحسابات">
          {setupSteps.map((step, index) => (
            <li key={step.id}>
              <button
                className={activeSetupStep === step.id ? "platform-setup-step is-active" : "platform-setup-step"}
                type="button"
                aria-current={activeSetupStep === step.id ? "step" : undefined}
                disabled={(step.id === "committee" || step.id === "accounts") && !selectedExam}
                onClick={() => openSetupStep(step.id)}
              >
                <span className="platform-setup-number">{index + 1}</span>
                <span>{step.label}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>}

      {viewerRole === "super_admin" && <details className="dashboard-disclosure">
        <summary><span>إنشاء امتحان</span><span>{exams.length} امتحان</span></summary>
        <form className="card space-y-3" onSubmit={(event) => void createExam(event)}>
          <div>
            <label className="label" htmlFor="exam-name">اسم الامتحان</label>
            <input id="exam-name" className="field" value={examName} onChange={(event) => setExamName(event.target.value)} minLength={2} maxLength={160} required />
          </div>
          <button className="btn btn-primary" disabled={busy}>{busy ? "جارٍ الحفظ..." : "إنشاء الامتحان"}</button>
        </form>
      </details>}

      {nodeTypesForViewer.length > 0 && <details ref={orgDetailsRef} className="dashboard-disclosure">
        <summary><span>المواقع الإدارية</span><span>{nodes.filter((node) => globalAdmin || isWithin(node.id, activeScopeNodeId, nodes)).length} نطاق</span></summary>
        <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
        <form className="card space-y-3" onSubmit={(event) => void createNode(event)}>
          <h2 className="text-lg font-bold">إضافة مدينة داخل محافظة</h2>
          <div>
            <label className="label" htmlFor="city-governorate">المحافظة</label>
            <select
              id="city-governorate"
              className="field"
              value={parentNodeId}
              onChange={(event) => setParentNodeId(event.target.value)}
              required
            >
              <option value="">اختر المحافظة</option>
              {parentOptions.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="org-node-name">الاسم</label>
            <input id="org-node-name" className="field" value={nodeName} onChange={(event) => setNodeName(event.target.value)} minLength={2} maxLength={160} required />
          </div>
          <button className="btn btn-primary" disabled={busy || !parentOptions.length}>إضافة المدينة</button>
          {!parentOptions.length && <p className="text-sm text-muted">لا توجد محافظة ضمن نطاقك الإداري.</p>}
        </form>
        <section className="card space-y-3">
          <h2 className="text-lg font-bold">شجرة النطاقات المتاحة</h2>
          <ul className="max-h-72 space-y-2 overflow-auto text-sm">
            {nodes.filter((node) => globalAdmin || isWithin(node.id, activeScopeNodeId, nodes)).map((node) => (
              <li key={node.id} className="flex items-center justify-between gap-2 border-b border-border pb-2">
                <span>{NODE_NAMES[node.node_type]} · {node.name}</span>
                <span className="text-xs text-muted">{node.parent_id ? nodes.find((parent) => parent.id === node.parent_id)?.name : "جذر"}</span>
              </li>
            ))}
          </ul>
        </section>
        </section>
      </details>}

      {selectedExam && <section className="grid gap-3 lg:grid-cols-2">
        <details ref={committeeDetailsRef} className="dashboard-disclosure">
          <summary><span>إضافة لجنة</span><span>{committees.length} حاليًا</span></summary>
        <form className="card space-y-3" onSubmit={(event) => void createCommittee(event)}>
          <p className="text-sm text-muted">اختر المدينة، واكتب مقر اللجنة؛ إذا لم يكن موجودًا فسيُنشأ مع اللجنة.</p>
          <div>
            <label className="label" htmlFor="committee-governorate">المحافظة</label>
            <select
              id="committee-governorate"
              className="field"
              value={committeeGovernorateId}
              disabled={viewerRole === "venue_admin"}
              onChange={(event) => {
                setCommitteeGovernorateId(event.target.value);
                setCommitteeCityId("");
                setCommitteeVenueName("");
              }}
              required
            >
              <option value="">اختر المحافظة</option>
              {governorateOptions.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="committee-city">المدينة</label>
            <select
              id="committee-city"
              className="field"
              value={committeeCityId}
              disabled={viewerRole === "venue_admin" || !committeeGovernorateId || !committeeCityOptions.length}
              onChange={(event) => {
                setCommitteeCityId(event.target.value);
                setCommitteeVenueName("");
              }}
              required
            >
              <option value="">اختر المدينة</option>
              {committeeCityOptions.map((node) => <option key={node.id} value={node.id}>{node.name}</option>)}
            </select>
            {committeeGovernorateId && !committeeCityOptions.length && <p className="mt-1 text-sm text-muted">لا توجد مدن في هذه المحافظة ضمن نطاقك. أضف المدينة أولًا.</p>}
          </div>
          <div>
            <label className="label" htmlFor="committee-venue">مقر اللجنة</label>
            <input id="committee-venue" className="field" value={committeeVenueName} onChange={(event) => setCommitteeVenueName(event.target.value)} readOnly={viewerRole === "venue_admin"} minLength={2} maxLength={160} required />
          </div>
          <div>
            <label className="label" htmlFor="committee-name">اسم اللجنة</label>
            <input id="committee-name" className="field" value={committeeName} onChange={(event) => setCommitteeName(event.target.value)} maxLength={120} required />
          </div>
          <div>
            <label className="label" htmlFor="expected-students">عدد الطلاب المتوقع (اختياري)</label>
            <input id="expected-students" className="field" type="number" min={0} max={10000} value={expectedStudents} onChange={(event) => setExpectedStudents(event.target.value)} />
          </div>
          <button className="btn btn-primary" disabled={busy || selectedExam.status === "approved" || !committeeCityId || committeeVenueName.trim().length < 2}>إضافة اللجنة</button>
          {selectedExam.status === "approved" && <p className="text-sm text-warn">الامتحان معتمد؛ الإضافات مقفلة.</p>}
        </form>

        </details>
        <details ref={accountDetailsRef} className="dashboard-disclosure">
          <summary><span>إنشاء حساب</span><span>{accounts.length} حاليًا</span></summary>
        <form className="card space-y-3" onSubmit={(event) => void createAccount(event)}>
          <div>
            <label className="label" htmlFor="account-name">اسم المستخدم الظاهر</label>
            <input id="account-name" className="field" value={displayName} onChange={(event) => setDisplayName(event.target.value)} maxLength={120} required />
          </div>
          <div>
            <label className="label" htmlFor="account-username">اسم الدخول (إنجليزي)</label>
            <input id="account-username" className="field" value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="off" maxLength={64} pattern="[A-Za-z0-9._-]{3,64}" required />
          </div>
          <div>
            <label className="label" htmlFor="account-role">الصلاحية</label>
            <select id="account-role" className="field" value={role} onChange={(event) => {
              const nextRole = event.target.value as AccountRole;
              setRole(nextRole);
              setCommitteeIds([]);
              const matchingType: NodeType | null = nextRole === "governorate_admin" ? "governorate"
                : nextRole === "venue_admin" ? "exam_venue" : null;
              if (matchingType) {
                const node = nodes.find((item) => item.node_type === matchingType && (globalAdmin || isWithin(item.id, activeScopeNodeId, nodes)));
                if (node) setScopeNodeId(node.id);
              } else setScopeNodeId(activeScopeNodeId);
            }}>
              {Object.entries(ROLE_NAMES).filter(([value]) => viewerRole === "super_admin"
                    || (viewerRole === "admin" && ["observer", "committee_head", "control", "grader"].includes(value))
                || (viewerRole === "governorate_admin" && value !== "governorate_admin")
                || (viewerRole === "venue_admin" && ["observer", "committee_head", "control", "grader"].includes(value)))
                .map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="account-scope">نطاق الحساب</label>
            <OrgNodePicker
              label="اختيار نطاق الحساب"
              nodes={nodes}
              options={accountScopeOptions}
              value={scopeNodeId}
              onChange={(value) => { setScopeNodeId(value); setCommitteeIds([]); }}
              required
              placeholder="ابحث عن نطاق الحساب"
            />
          </div>
          {committeeRole && <fieldset className="space-y-2">
            <legend className="label">اللجان المكلّف بها</legend>
            {!committeeOptions.length && <p className="text-sm text-muted">لا توجد لجان داخل هذا النطاق.</p>}
            {!!committeeOptions.length && <OrgNodePicker
              label="اختيار اللجان المكلّف بها"
              nodes={committeePickerNodes}
              options={committeePickerOptions}
              multiple
              value={committeeIds}
              onChange={setCommitteeIds}
              placeholder="ابحث واختر اللجان"
            />}
          </fieldset>}
          <button className="btn btn-primary" disabled={busy || (committeeRole && !committeeOptions.length) || (!regionalRole && selectedExam.status === "approved")}>إنشاء الحساب وكلمة مرور مؤقتة</button>
        </form>
        </details>
      </section>}

      {temporaryPassword && <section className="card border border-warn/50" aria-live="polite">
        <h2 className="font-bold text-warn">كلمة المرور المؤقتة — تُعرض مرة واحدة</h2>
        <p className="mt-2 text-sm text-muted">انسخها وأرسلها للمستخدم بأمان. سيُطلب منه تغييرها عند أول تسجيل دخول.</p>
        <code className="mt-3 block select-all break-all rounded-lg bg-surface-2 p-3 font-mono" dir="ltr">{temporaryPassword}</code>
      </section>}

      {selectedExam && <details className="dashboard-disclosure">
        <summary><span>عرض اللجان والحسابات</span><span>{committees.length} لجنة · {accounts.length} حساب</span></summary>
        <section className="card space-y-4">
        <details className="dashboard-disclosure">
          <summary><span>اللجان</span><span>{committees.length}</span></summary>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-muted"><tr><th scope="col" className="p-2 text-start">اللجنة</th><th scope="col" className="p-2 text-start">العدد المتوقع</th><th scope="col" className="p-2 text-start">الحسابات المكلّفة</th></tr></thead>
            <tbody>{committees.map((committee) => <tr key={committee.id} className="border-t border-border">
              <td className="p-2">{committee.name}</td><td className="p-2">{committee.expected_students ?? "—"}</td><td className="p-2">{committee.assigned_users}</td>
            </tr>)}
            {!committees.length && <tr><td colSpan={3} className="p-3 text-muted">لا توجد لجان.</td></tr>}</tbody>
          </table>
        </div>
        </details>
        <details className="dashboard-disclosure">
          <summary><span>الحسابات</span><span>{accounts.length}</span></summary>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-muted"><tr><th scope="col" className="p-2 text-start">المستخدم</th><th scope="col" className="p-2 text-start">اسم الدخول</th><th scope="col" className="p-2 text-start">الصلاحية</th><th scope="col" className="p-2 text-start">اللجان</th><th scope="col" className="p-2 text-start">الحالة</th></tr></thead>
            <tbody>{accounts.map((account) => <tr key={account.id} className="border-t border-border">
              <td className="p-2">{account.display_name}</td><td className="p-2" dir="ltr">{account.username}</td><td className="p-2">{ROLE_NAMES[account.role] ?? account.role}</td>
              <td className="p-2">{account.committees.length ? account.committees.join("، ") : "—"}</td><td className="p-2">{account.must_change_password ? "بانتظار تغيير كلمة المرور" : "مفعّل"}</td>
            </tr>)}
            {!accounts.length && <tr><td colSpan={5} className="p-3 text-muted">لا توجد حسابات لهذا الامتحان.</td></tr>}</tbody>
          </table>
        </div>
        </details>
        </section>
      </details>}
      {selectedExam && <details className="dashboard-disclosure">
        <summary><span>سجل الإدارة</span><span>{auditEntries.length} إجراء</span></summary>
        <section className="card space-y-3">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-sm">
            <thead className="text-muted"><tr><th className="p-2 text-start">الوقت</th><th className="p-2 text-start">المستخدم</th><th className="p-2 text-start">الإجراء</th><th className="p-2 text-start">اللجنة</th><th className="p-2 text-start">التفاصيل</th></tr></thead>
            <tbody>{auditEntries.map((entry) => <tr key={entry.id} className="border-t border-border">
              <td dir="ltr" className="p-2 text-muted">{new Date(entry.created_at).toLocaleString("ar-EG", { timeZone: "Africa/Cairo" })}</td>
              <td className="p-2">{entry.display_name ?? entry.username ?? "-"}</td>
              <td className="p-2 font-semibold">{entry.action}</td>
              <td className="p-2">{entry.committee_name ?? "-"}</td>
              <td className="max-w-sm p-2 break-words text-xs text-muted">{JSON.stringify(entry.details)}</td>
            </tr>)}
            {!auditEntries.length && <tr><td colSpan={5} className="p-3 text-muted">لا توجد إجراءات مسجلة بعد.</td></tr>}</tbody>
          </table>
        </div>
        </section>
      </details>}
    </div>
    </AppShell>
  );
}
