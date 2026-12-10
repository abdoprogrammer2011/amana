"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { buildLayoutManifest, choiceLabels, type ChoiceStyle, type SheetLayoutConfig } from "@/config/sheet";
import { AppShell } from "@/components/AppShell";
import { OrgNodePicker, type OrgNodeOption } from "@/components/OrgNodePicker";

type Data = { exam: { id: string; name: string; status: string; approved_at: string | null; has_key: boolean }; committees: { id: string; name: string; org_node_id: string; scope_path: string; bound: number; submitted: number; control: number; grading: number; closed_at: string | null; open_flags: number }[]; heatmap: { governorate_id: string; governorate_name: string; committee_count: number; open_flags: number }[]; flags: { id: string; type: string; severity: string; status: string; committee_id: string | null; serial: string | null; created_at: string; details: Record<string, unknown> }[]; byType: { type: string; n: number }[]; anomalies: { rule: string; severity: string; committee_id: string | null; detail: Record<string, unknown> }[]; timeline: { ts: string; committee_id: string | null; stage: string; result: string | null }[]; grades: { n: number; avg: number }; eventCount: number; at: string };
type ExamOption = { id: string; name: string; status: string };
type SheetTemplate = { id: string; name: string; config: SheetLayoutConfig };
type PrintJob = {
  id: string;
  kind: "committee_pdf" | "venue_zip";
  status: "queued" | "running" | "completed" | "failed";
  progress: number;
  total_items: number;
  completed_items: number;
  error: string | null;
  committee_name: string | null;
  filename: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  created_at: string;
};
type ActionDialogKind = "resolveFlag" | "twoFactor" | "manualEntry" | "replaceSheet";
type ActionForm = {
  flagNote: string;
  twoFactorCode: string;
  sheetSerial: string;
  studentCode: string;
  committeeId: string;
  approvedBy: string;
  manualReason: string;
  oldSerial: string;
  replacementReason: "lost" | "damaged";
  replacementNote: string;
};
const SEV: Record<string, string> = { high: "text-danger", medium: "text-warn", low: "text-muted" };
const RULE: Record<string, string> = { duplicate_scans: "مسح مكرر", late_submission: "تسليم متأخر عن وسيط اللجان", repeated_mismatch: "عدم تطابق متكرر", scan_gap: "فجوة غير معتادة بين المسحات" };

export default function Dashboard() {
  const [d, setD] = useState<Data | null>(null);
  const [examOptions, setExamOptions] = useState<ExamOption[]>([]);
  const [selectedExamId, setSelectedExamId] = useState("");
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [canManagePlatform, setCanManagePlatform] = useState(false);
  const [chain, setChain] = useState("");
  const [err, setErr] = useState("");
  const [sheetMsg, setSheetMsg] = useState("");
  const [sheetBusy, setSheetBusy] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [subject, setSubject] = useState("");
  const [sheetCommitteeId, setSheetCommitteeId] = useState("");
  const [sheetCount, setSheetCount] = useState(30);
  const [questionCount, setQuestionCount] = useState(50);
  const [essayCount, setEssayCount] = useState(0);
  const [essayLines, setEssayLines] = useState(5);
  const [choiceStyle, setChoiceStyle] = useState<ChoiceStyle>("arabic");
  const [examRound, setExamRound] = useState("الدور الأول");
  const [examYear, setExamYear] = useState(new Date().getFullYear());
  const [choiceCount, setChoiceCount] = useState(4);
  const [trueFalse, setTrueFalse] = useState(false);
  const [columns, setColumns] = useState<2 | 3 | 4>(2);
  const [demoWatermark, setDemoWatermark] = useState(false);
  const [templates, setTemplates] = useState<SheetTemplate[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [printJobs, setPrintJobs] = useState<PrintJob[]>([]);
  const [printBusy, setPrintBusy] = useState(false);
  const [printJobMsg, setPrintJobMsg] = useState("");
  const sheetsDialog = useRef<HTMLDialogElement>(null);
  const actionDialogRef = useRef<HTMLDialogElement>(null);
  const actionsMenu = useRef<HTMLDetailsElement>(null);
  const [actionDialog, setActionDialog] = useState<ActionDialogKind | null>(null);
  const [actionDialogError, setActionDialogError] = useState("");
  const [actionDialogBusy, setActionDialogBusy] = useState(false);
  const [actionFlagId, setActionFlagId] = useState("");
  const [actionForm, setActionForm] = useState<ActionForm>({
    flagNote: "",
    twoFactorCode: "",
    sheetSerial: "",
    studentCode: "",
    committeeId: "",
    approvedBy: "",
    manualReason: "",
    oldSerial: "",
    replacementReason: "lost",
    replacementNote: "",
  });
  const [twoFactorSetup, setTwoFactorSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [templateName, setTemplateName] = useState("");
  const previewConfig = useMemo<SheetLayoutConfig>(() => ({
    subject: subject || "اسم المادة",
    examRound,
    examYear,
    questionCount,
    choiceStyle,
    choiceCount: trueFalse ? 2 : choiceCount,
    trueFalse,
    columns,
    essayCount,
    essayLines,
    demoWatermark,
  }), [subject, examRound, examYear, questionCount, choiceStyle, choiceCount, trueFalse, columns, essayCount, essayLines, demoWatermark]);
  const previewManifest = useMemo(() => buildLayoutManifest(previewConfig, "preview"), [previewConfig]);
  const load = useCallback(async () => {
    if (!selectedExamId) return;
    const r = await fetch(`/api/admin/overview?examId=${encodeURIComponent(selectedExamId)}`);
    if (r.status === 401 || r.status === 403) { window.location.href = "/login"; return; }
    if (r.ok) setD(await r.json()); else setErr("تعذر تحميل بيانات الامتحان المحدد");
    const jobsResponse = await fetch(`/api/admin/print-jobs?examId=${encodeURIComponent(selectedExamId)}&pageSize=25`);
    if (jobsResponse.ok) {
      const result = await jobsResponse.json() as { jobs: PrintJob[] };
      setPrintJobs(result.jobs);
    }
  }, [selectedExamId]);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [examResponse, meResponse] = await Promise.all([fetch("/api/admin/exams"), fetch("/api/auth/me")]);
        if (examResponse.status === 401 || examResponse.status === 403) { window.location.href = "/login"; return; }
        if (!examResponse.ok) throw new Error("exams");
        const result = await examResponse.json() as { exams: ExamOption[] };
        const me = meResponse.ok ? await meResponse.json() : null;
        if (!active) return;
        setExamOptions(result.exams);
        setIsSuperAdmin(me?.user?.role === "super_admin" || me?.user?.role === "admin");
        setCanManagePlatform(["super_admin", "admin", "governorate_admin", "directorate_admin", "venue_admin"].includes(me?.user?.role));
        setSelectedExamId((current) => current || result.exams[0]?.id || "");
        if (!result.exams.length) setErr("لا توجد امتحانات. أنشئ امتحانًا من إدارة المنصة أولًا.");
      } catch {
        if (active) setErr("تعذر تحميل قائمة الامتحانات.");
      }
    })();
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!selectedExamId) return;
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load, selectedExamId]);
  useEffect(() => {
    function closeOnOutsidePointer(event: PointerEvent) {
      const menu = actionsMenu.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    }
    function closeOnEscape(event: KeyboardEvent) {
      const menu = actionsMenu.current;
      if (event.key === "Escape" && menu?.open) {
        menu.open = false;
        menu.querySelector("summary")?.focus();
      }
    }
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, []);

  async function verify() {
    const r = await (await fetch(`/api/admin/verify-chain?examId=${encodeURIComponent(selectedExamId)}`, { method: "POST" })).json();
    setChain(r.ok ? `السلسلة سليمة (${r.count} حدث).` : `تم اكتشاف تلاعب عند الحدث رقم ${r.brokenAt + 1} (${r.reason === "hash" ? "محتوى معدّل" : "ترتيب أو حذف"}).`);
  }
  async function logout() {
    setLogoutBusy(true);
    setErr("");
    try {
      const response = await fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok) {
        setErr("تعذر تسجيل الخروج. حاول مرة أخرى.");
        return;
      }
      window.location.replace("/login");
    } catch {
      setErr("تعذر الاتصال بالخادم لتسجيل الخروج.");
    } finally {
      setLogoutBusy(false);
    }
  }
  async function resolve(id: string) {
    openActionDialog("resolveFlag", id);
  }
  function openSheetsDialog() {
    setSubject(d?.exam.name ?? "");
    setSheetCommitteeId(d?.committees[0]?.id ?? "");
    setSheetMsg("");
    sheetsDialog.current?.showModal();
    if (d) void loadTemplates(d.exam.id);
  }
  async function loadTemplates(examId: string) {
    const response = await fetch(`/api/admin/sheets/templates?examId=${encodeURIComponent(examId)}`);
    if (!response.ok) { setSheetMsg("تعذر تحميل القوالب المحفوظة."); return; }
    const result = await response.json() as { templates: SheetTemplate[] };
    setTemplates(result.templates);
  }
  function applyTemplate(id: string) {
    setTemplateId(id);
    const config = templates.find((template) => template.id === id)?.config;
    if (!config) return;
    setSubject(config.subject);
    setExamRound(config.examRound);
    setExamYear(config.examYear);
    setQuestionCount(config.questionCount);
    setChoiceStyle(config.choiceStyle);
    setChoiceCount(config.choiceCount);
    setTrueFalse(config.trueFalse);
    setColumns(config.columns);
    setEssayCount(config.essayCount);
    setEssayLines(config.essayLines);
    setDemoWatermark(config.demoWatermark);
  }
  async function saveTemplate() {
    if (!d) return;
    if (!templateName.trim()) { setSheetMsg("اكتب اسمًا للقالب قبل الحفظ."); return; }
    const response = await fetch("/api/admin/sheets/templates", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ examId: d.exam.id, name: templateName.trim(), config: previewConfig }),
    });
    if (!response.ok) { setSheetMsg("تعذر حفظ القالب."); return; }
    setSheetMsg("تم حفظ القالب.");
    setTemplateName("");
    await loadTemplates(d.exam.id);
  }

  function openActionDialog(kind: ActionDialogKind, flagId = "") {
    setActionDialog(kind);
    setActionDialogError("");
    setActionDialogBusy(kind === "twoFactor");
    setActionFlagId(flagId);
    setActionForm({
      flagNote: "",
      twoFactorCode: "",
      sheetSerial: "",
      studentCode: "",
      committeeId: d?.committees[0]?.id ?? "",
      approvedBy: "",
      manualReason: "",
      oldSerial: "",
      replacementReason: "lost",
      replacementNote: "",
    });
    setTwoFactorSetup(null);
    setRecoveryCodes([]);
    actionDialogRef.current?.showModal();
    if (kind === "twoFactor") {
      void (async () => {
        try {
          const response = await fetch("/api/auth/2fa");
          const setup = await response.json() as { enabled?: boolean; secret?: string; uri?: string };
          if (setup.enabled) {
            setActionDialogError("المصادقة الثنائية مفعّلة بالفعل.");
          } else if (setup.secret) {
            setTwoFactorSetup({ secret: setup.secret, uri: setup.uri ?? "" });
          } else {
            setActionDialogError("تعذر بدء إعداد المصادقة الثنائية.");
          }
        } catch {
          setActionDialogError("تعذر الاتصال بخدمة المصادقة الثنائية.");
        } finally {
          setActionDialogBusy(false);
        }
      })();
    }
  }

  async function submitActionDialog(event: React.FormEvent) {
    event.preventDefault();
    if (!d || !actionDialog) return;
    setActionDialogBusy(true);
    setActionDialogError("");
    try {
      if (actionDialog === "resolveFlag") {
        const response = await fetch("/api/admin/flags", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id: actionFlagId, note: actionForm.flagNote.trim() }),
        });
        if (!response.ok) throw new Error("تعذر إغلاق البلاغ. تحقق من السبب وحالة البلاغ.");
        setActionDialog(null);
        actionDialogRef.current?.close();
        setSheetMsg("تم إغلاق البلاغ وتسجيل السبب.");
        void load();
      } else if (actionDialog === "twoFactor") {
        const response = await fetch("/api/auth/2fa", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: actionForm.twoFactorCode }),
        });
        const enabled = await response.json() as { recoveryCodes?: string[] };
        if (!response.ok) throw new Error("تعذر تفعيل المصادقة الثنائية. تحقق من الرمز والتوقيت.");
        setRecoveryCodes(enabled.recoveryCodes ?? []);
        setActionDialogError("");
        setSheetMsg("تم تفعيل المصادقة الثنائية. احفظ أكواد الاسترداد من النافذة.");
        setActionDialog("twoFactor");
      } else if (actionDialog === "manualEntry") {
        const response = await fetch("/api/admin/manual-entry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            examId: d.exam.id,
            sheetSerial: actionForm.sheetSerial.trim(),
            studentCode: actionForm.studentCode.trim(),
            committeeId: actionForm.committeeId,
            reason: actionForm.manualReason.trim(),
            approvedBy: actionForm.approvedBy.trim(),
          }),
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({ error: "manual_entry_failed" })) as { error?: string };
          throw new Error(result.error === "committee_head_approval_required"
            ? "الموافقة لا تطابق رئيس لجنة مسجلًا ومكلفًا بهذه اللجنة."
            : result.error === "sheet_not_found" ? "رقم الورقة غير موجود ضمن اللجنة والامتحان." : "تعذر تسجيل الإدخال اليدوي.");
        }
        setActionDialog(null);
        actionDialogRef.current?.close();
        setSheetMsg("تم تسجيل الإدخال اليدوي كحدث استثنائي وبلغ عنه.");
        void load();
      } else {
        const response = await fetch("/api/admin/replacements", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            examId: d.exam.id,
            oldSerial: actionForm.oldSerial.trim(),
            reason: actionForm.replacementReason,
            reasonNote: actionForm.replacementNote.trim(),
          }),
        });
        if (!response.ok) {
          const result = await response.json().catch(() => ({ error: "replacement_failed" })) as { error?: string };
          throw new Error(result.error === "sheet_already_voided"
            ? "هذه الورقة ملغاة بالفعل."
            : result.error === "sheet_not_found" ? "رقم الورقة غير موجود في الامتحان المحدد." : "تعذر إصدار ورقة البديل.");
        }
        const blob = await response.blob();
        const replacementSerial = response.headers.get("x-amana-replacement-serial") ?? "";
        const url = URL.createObjectURL(blob);
        const download = document.createElement("a");
        download.href = url;
        download.download = `amana-replacement-${replacementSerial || "sheet"}.pdf`;
        download.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setActionDialog(null);
        actionDialogRef.current?.close();
        setSheetMsg(`تم إبطال الورقة وإصدار البديل ${replacementSerial}.`);
        void load();
      }
    } catch (error) {
      setActionDialogError(error instanceof Error ? error.message : "تعذر إتمام العملية.");
    } finally {
      setActionDialogBusy(false);
    }
  }
  async function createSheets(e: React.FormEvent) {
    e.preventDefault();
    if (!d) return;
    setSheetBusy(true); setSheetMsg("");
    const printWindow = window.open("", "_blank");
    const approved = d.exam.status === "approved";
    try {
      const response = approved
        ? await fetch(`/api/admin/sheets?examId=${encodeURIComponent(d.exam.id)}`)
        : await fetch("/api/admin/sheets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            examId: d.exam.id,
            committeeId: sheetCommitteeId,
            subject,
            count: sheetCount,
            examRound,
            examYear,
            questionCount,
            choiceStyle,
            choiceCount: trueFalse ? 2 : choiceCount,
            trueFalse,
            columns,
            essayCount,
            essayLines,
            demoWatermark,
          }),
        });
      if (!response.ok) {
        const result = await response.json();
        if (printWindow) printWindow.close();
        setSheetMsg(result.error === "exam_approved"
          ? "تم اعتماد الامتحان؛ لا يمكن إصدار أوراق جديدة."
          : result.error === "no_sheets"
            ? "لا توجد أوراق صادرة لهذا الامتحان لإعادة طباعتها."
            : result.error === "no_exam"
              ? "الامتحان غير موجود."
              : approved ? "تعذر تحميل الأوراق الصادرة." : "تعذر إصدار الأوراق. راجع البيانات وحاول مرة أخرى.");
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      if (printWindow) {
        printWindow.location.href = url;
        window.setTimeout(() => URL.revokeObjectURL(url), 120_000);
      } else {
        const a = document.createElement("a");
        a.href = url; a.download = "amana-bubble-sheets.pdf"; a.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
      sheetsDialog.current?.close();
      setSheetMsg(approved
        ? "تم تجهيز نسخة PDF من جميع الأوراق الصادرة سابقًا وبإعداداتها الأصلية."
        : `تم إصدار ${sheetCount} ورقة بمسلسل موقّع. افتح ملف PDF للطباعة.`);
      if (!approved) void load();
    } catch {
      if (printWindow) printWindow.close();
      setSheetMsg("تعذر الاتصال بالخادم لإصدار الأوراق.");
    } finally { setSheetBusy(false); }
  }
  async function createCommitteePrintJobs() {
    if (!d || !d.committees.length) return;
    setPrintBusy(true);
    setPrintJobMsg("");
    try {
      const response = await fetch("/api/admin/print-jobs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "committee_pdf",
          requestId: crypto.randomUUID(),
          examId: d.exam.id,
          committeeIds: d.committees.map((committee) => committee.id),
        }),
      });
      const result = await response.json() as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "print_jobs_failed");
      setPrintJobMsg(`تم إرسال/إعداد ${d.committees.length} وظيفة طباعة لكل لجنة.`);
      void load();
    } catch (reason) {
      setPrintJobMsg(reason instanceof Error && reason.message === "no_sheets" ? "لا توجد أوراق صادرة لبعض اللجان." : "تعذر إنشاء وظائف الطباعة.");
    } finally {
      setPrintBusy(false);
    }
  }
  async function retryPrintJob(jobId: string) {
    setPrintBusy(true);
    setPrintJobMsg("");
    try {
      const response = await fetch(`/api/admin/print-jobs/${encodeURIComponent(jobId)}/retry`, { method: "POST" });
      if (!response.ok) throw new Error("retry_failed");
      setPrintJobMsg("تمت إعادة تشغيل وظيفة الطباعة.");
      void load();
    } catch {
      setPrintJobMsg("تعذر إعادة تشغيل الوظيفة.");
    } finally {
      setPrintBusy(false);
    }
  }
  async function toggleTrainingMode() {
    if (!d || !d.committees.length) return;
    const committeeId = d.committees[0].id;
    try {
      const response = await fetch("/api/admin/training", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ examId: d.exam.id, committeeId, activate: true }),
      });
      const result = await response.json() as { fakePayloads?: string[]; error?: string };
      if (!response.ok) { setSheetMsg(result.error === "forbidden" ? "وضع التدريب متاح للإدارة فقط." : "تعذر تشغيل وضع التدريب."); return; }
      const payload = result.fakePayloads?.[0];
      setSheetMsg(payload ? `تم تشغيل وضع التدريب. نموذج QR تجريبي: ${payload.slice(0, 24)}...` : "تم تشغيل وضع التدريب.");
    } catch {
      setSheetMsg("تعذر الاتصال بخادم وضع التدريب.");
    }
  }
  async function approve() {
    const r = await fetch("/api/admin/approve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ examId: selectedExamId, approve: true }) });
    const j = await r.json();
    setErr(r.ok ? "" : j.error === "open_flags" ? `لا يمكن الاعتماد: ${j.open} بلاغ مفتوح.` : "تعذر الاعتماد");
    void load();
  }
  if (!d) return <main className="mx-auto max-w-4xl space-y-4 p-6 text-muted">{err || "جارٍ التحميل..."}{canManagePlatform && <a className="btn inline-flex" href="/platform">إدارة المنصة</a>}</main>;
  const openFlags = d.flags.filter((f) => f.status === "open");
  const maxSheetBatch = Math.min(500, Math.floor(2000 / (essayCount + 1)));
  const previewChoices = choiceLabels(choiceStyle, trueFalse ? 2 : choiceCount, trueFalse);
  const boundSheets = d.committees.reduce((total, committee) => total + committee.bound, 0);
  const submittedSheets = d.committees.reduce((total, committee) => total + committee.submitted, 0);
  const committeePickerOptions: OrgNodeOption[] = d.committees.map((committee) => ({
    id: committee.id,
    name: committee.name,
    node_type: "committee",
    parent_id: null,
    path: `${committee.scope_path} / اللجنة · ${committee.name}`,
  }));
  return (
    <AppShell active="dashboard" eyebrow="إدارة الامتحان" title="لوحة المتابعة">
    <div className="dashboard-page space-y-5">
      <header className="dashboard-header">
        <div className="dashboard-exam-picker">
          <label className="label" htmlFor="dashboard-exam">الامتحان النشط</label>
          <select id="dashboard-exam" className="field mt-1 max-w-md" value={selectedExamId} onChange={(event) => { setD(null); setSelectedExamId(event.target.value); }}>
            {examOptions.map((exam) => <option key={exam.id} value={exam.id}>{exam.name} · {exam.status === "approved" ? "معتمد" : "مفتوح"}</option>)}
          </select>
          <span className={`dashboard-status ${d.exam.status === "approved" ? "dashboard-status-approved" : "dashboard-status-open"}`}>
            {d.exam.status === "approved" ? "معتمد" : "مفتوح"}
          </span>
        </div>
        <div className="dashboard-toolbar no-print">
          <button className="btn btn-primary" onClick={openSheetsDialog}>طباعة بابل شيت</button>
          <details
            ref={actionsMenu}
            className="dashboard-menu"
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest("a, button")) event.currentTarget.open = false;
            }}
          >
            <summary className="dashboard-menu-trigger">
              إجراءات إدارية <span aria-hidden="true">⌄</span>
            </summary>
            <div className="dashboard-menu-panel">
              {isSuperAdmin && <button className="dashboard-menu-item" onClick={verify}>التحقق من السجل</button>}
              <button className="dashboard-menu-item" onClick={() => openActionDialog("replaceSheet")} disabled={sheetBusy}>استبدال ورقة تالفة أو مفقودة</button>
              <button className="dashboard-menu-item" onClick={() => openActionDialog("twoFactor")}>إعداد المصادقة الثنائية</button>
              <button className="dashboard-menu-item" onClick={() => void toggleTrainingMode()}>وضع تدريب الملاحظ</button>
              <button className="dashboard-menu-item" onClick={() => openActionDialog("manualEntry")} disabled={!d.committees.length}>تسجيل استلام يدوي</button>
              {isSuperAdmin && (
                <>
                  <div className="dashboard-menu-divider" />
                  <button className="dashboard-menu-item dashboard-menu-item-danger" onClick={approve} disabled={d.exam.status === "approved"}>اعتماد الامتحان</button>
                </>
              )}
            </div>
          </details>
        </div>
      </header>
      {chain && <p role="status" className={`card ${chain.includes("سليمة") ? "text-success" : "text-danger"}`}>{chain}</p>}
      {err && <p role="alert" className="text-danger">{err}</p>}
      {sheetMsg && <p role="status" className="card text-success">{sheetMsg}</p>}

      <section className="dashboard-metrics" aria-label="ملخص الامتحان">
        <article className="dashboard-metric"><span>اللجان</span><strong>{d.committees.length}</strong></article>
        <article className="dashboard-metric"><span>أوراق مرتبطة</span><strong>{boundSheets}</strong></article>
        <article className="dashboard-metric"><span>أوراق مستلمة</span><strong>{submittedSheets}</strong></article>
        <article className="dashboard-metric dashboard-metric-alert"><span>بلاغات مفتوحة</span><strong>{openFlags.length}</strong></article>
      </section>

      <dialog ref={sheetsDialog} aria-labelledby="sheets-title" className="max-h-[92vh] w-[min(76rem,calc(100%-2rem))] overflow-y-auto rounded-2xl border border-border bg-surface p-0 text-text shadow-xl backdrop:bg-black/70">
        <form onSubmit={(e) => void createSheets(e)} className="space-y-4 p-5" dir="rtl">
          <header className="flex items-start justify-between gap-3">
            <div><h2 id="sheets-title" className="text-xl font-bold">{d.exam.status === "approved" ? "إعادة طباعة الأوراق الصادرة" : "إعداد وطباعة البابل شيت"}</h2><p className="mt-1 text-sm text-muted">خصص النموذج ثم راجع المعاينة قبل الطباعة.</p></div>
            <button type="button" className="btn" aria-label="إغلاق" onClick={() => sheetsDialog.current?.close()}>إغلاق</button>
          </header>
          {d.exam.status === "approved" && <p className="rounded-lg border border-warn/40 bg-warn/10 p-3 text-sm text-warn">الامتحان معتمد؛ لن تُصدر أوراق جديدة. سيُحمّل PDF لكل الأوراق الصادرة سابقًا بإعداداتها الأصلية.</p>}
          <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,0.8fr)]">
            <fieldset disabled={d.exam.status === "approved"} className="grid content-start gap-3 sm:grid-cols-2">
              <legend className="sr-only">إعدادات الورقة</legend>
              <div className="sm:col-span-2"><label className="label" htmlFor="sheet-subject">اسم المادة</label><input id="sheet-subject" className="field" value={subject} onChange={(e) => setSubject(e.target.value)} minLength={2} maxLength={100} required /></div>
              <div className="sm:col-span-2"><label className="label">اللجنة المخصص لها هذا الإصدار</label><OrgNodePicker label="اختيار لجنة الإصدار" nodes={committeePickerOptions} options={committeePickerOptions} value={sheetCommitteeId} onChange={setSheetCommitteeId} required placeholder="ابحث عن اللجنة أو موقعها" /></div>
              <div><label className="label" htmlFor="exam-round">دور الامتحان</label><input id="exam-round" className="field" value={examRound} onChange={(e) => setExamRound(e.target.value)} maxLength={40} required /></div>
              <div><label className="label" htmlFor="exam-year">السنة</label><input id="exam-year" className="field" type="number" min={2000} max={2100} value={examYear} onChange={(e) => setExamYear(Number(e.target.value))} required /></div>
              <div><label className="label" htmlFor="sheet-count">عدد الأوراق</label><input id="sheet-count" className="field" type="number" min={1} max={maxSheetBatch} value={sheetCount} onChange={(e) => setSheetCount(Number(e.target.value))} required /><p className="mt-1 text-xs text-muted">حتى {maxSheetBatch} ورقة في الطلب.</p></div>
              <div><label className="label" htmlFor="question-count">عدد أسئلة الاختيار (1–100)</label><input id="question-count" className="field" type="number" min={1} max={100} value={questionCount} onChange={(e) => setQuestionCount(Number(e.target.value))} required /></div>
              <div><label className="label" htmlFor="choice-style">رموز الاختيارات</label><select id="choice-style" className="field" value={choiceStyle} onChange={(e) => setChoiceStyle(e.target.value as ChoiceStyle)}><option value="arabic">عربي: أ، ب، ج...</option><option value="latin">لاتيني: A, B, C...</option><option value="numeric">أرقام: 1، 2، 3...</option></select></div>
              <div><label className="label" htmlFor="choice-count">عدد الاختيارات</label><select id="choice-count" className="field" value={trueFalse ? 2 : choiceCount} disabled={trueFalse} onChange={(e) => setChoiceCount(Number(e.target.value))}>{[3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}</select></div>
              <label className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm"><input type="checkbox" checked={trueFalse} onChange={(e) => setTrueFalse(e.target.checked)} />نمط صح / خطأ (صح، خطأ)</label>
              <div><label className="label" htmlFor="columns">أعمدة الاختيار</label><select id="columns" className="field" value={columns} onChange={(e) => setColumns(Number(e.target.value) as 2 | 3 | 4)}>{[2, 3, 4].map((n) => <option key={n} value={n}>{n} أعمدة</option>)}</select></div>
              <div><label className="label" htmlFor="essay-enabled">قسم مقالي</label><select id="essay-enabled" className="field" value={essayCount > 0 ? "yes" : "no"} onChange={(e) => setEssayCount(e.target.value === "yes" ? 1 : 0)}><option value="no">لا</option><option value="yes">نعم</option></select></div>
              {essayCount > 0 && <>
                <div><label className="label" htmlFor="essay-count">عدد الأسئلة المقالية</label><input id="essay-count" className="field" type="number" min={1} max={20} value={essayCount} onChange={(e) => setEssayCount(Number(e.target.value))} required /></div>
                <div><label className="label" htmlFor="essay-lines">سطور لكل سؤال مقالي</label><input id="essay-lines" className="field" type="number" min={1} max={12} value={essayLines} onChange={(e) => setEssayLines(Number(e.target.value))} required /></div>
              </>}
              <label className="flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm sm:col-span-2"><input type="checkbox" checked={demoWatermark} onChange={(e) => setDemoWatermark(e.target.checked)} />إضافة علامة مائية «نموذج تجريبي»</label>
              <div className="sm:col-span-2 space-y-2">
                <label className="label" htmlFor="sheet-template">قالب محفوظ</label>
                <select id="sheet-template" className="field" value={templateId} onChange={(e) => applyTemplate(e.target.value)}><option value="">اختر قالبًا</option>{templates.map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}</select>
                <div className="flex gap-2">
                  <input className="field" aria-label="اسم القالب الجديد" placeholder="اسم القالب الجديد" value={templateName} onChange={(event) => setTemplateName(event.target.value)} maxLength={100} />
                  <button type="button" className="btn shrink-0" onClick={() => void saveTemplate()}>حفظ القالب</button>
                </div>
              </div>
            </fieldset>
            <section aria-label="معاينة حية للورقة" className="space-y-2">
              <h3 className="font-bold">معاينة حية · {previewConfig.questionCount} سؤال</h3>
              <svg viewBox="0 0 210 297" role="img" aria-label={`معاينة هندسة البابل شيت: ${previewConfig.questionCount} سؤال، ${previewConfig.columns} أعمدة`} className="mx-auto max-h-[34rem] w-full rounded-lg border border-border bg-white">
                <rect x="0" y="0" width="210" height="297" fill="white" />
                {previewManifest.marks.map((mark, i) => <rect key={`m${i}`} x={mark.x} y={mark.y} width={mark.size} height={mark.size} fill="black" />)}
                <text x="105" y="19" textAnchor="middle" fontSize="4" fill="black">{previewConfig.subject} · {previewConfig.examYear}</text>
                <rect x={previewManifest.qr.x} y={previewManifest.qr.y} width={previewManifest.qr.size} height={previewManifest.qr.size} fill="#e5e7eb" stroke="#111827" />
                <text x={previewManifest.qr.x + previewManifest.qr.size / 2} y={previewManifest.qr.y + previewManifest.qr.size / 2} textAnchor="middle" fontSize="5" fill="#111827">QR</text>
                {previewManifest.questions.map((q) => <text key={`q${q.question}`} x={q.x} y={q.y + 1} textAnchor="end" fontSize="2.4" fill="black">{q.question + 1}</text>)}
                {previewManifest.answers.map((bubble) => <circle key={`a${bubble.question}-${bubble.choice}`} cx={bubble.x} cy={bubble.y} r={bubble.radius} fill="white" stroke="black" strokeWidth="0.35" />)}
                {previewManifest.questions.filter((q) => q.question % previewManifest.rowsPerColumn === 0).flatMap((q) => previewChoices.map((label, index) => {
                  const bubble = previewManifest.answers.find((item) => item.question === q.question && item.choice === index);
                  return bubble ? <text key={`h${q.question}-${index}`} x={bubble.x} y={bubble.y - 5} textAnchor="middle" fontSize="2.5" fill="black">{label}</text> : null;
                }))}
                {demoWatermark && <text x="105" y="289" textAnchor="middle" fontSize="4" fill="#aaa">نموذج تجريبي</text>}
              </svg>
            </section>
          </div>
          {sheetMsg && <p role="alert" className="text-sm text-danger">{sheetMsg}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn" onClick={() => sheetsDialog.current?.close()}>إلغاء</button>
            <button className="btn btn-primary" disabled={sheetBusy || (d.exam.status !== "approved" && !sheetCommitteeId)}>{sheetBusy ? "جارٍ تجهيز PDF..." : d.exam.status === "approved" ? "تحميل PDF للأوراق الصادرة" : "إنشاء PDF للطباعة"}</button>
          </div>
        </form>
      </dialog>

      <dialog ref={actionDialogRef} aria-labelledby="action-dialog-title" className="app-action-dialog">
        <form className="space-y-4" onSubmit={(event) => void submitActionDialog(event)} dir="rtl">
          <header className="flex items-start justify-between gap-4">
            <div>
              <h2 id="action-dialog-title" className="text-xl font-bold">
                {actionDialog === "resolveFlag" ? "إغلاق البلاغ"
                  : actionDialog === "twoFactor" ? "إعداد المصادقة الثنائية"
                    : actionDialog === "manualEntry" ? "تسجيل استلام يدوي"
                      : "استبدال ورقة"}
              </h2>
              <p className="mt-1 text-sm text-muted">
                {actionDialog === "resolveFlag" ? "اكتب سبب الإغلاق ليُحفظ في سجل البلاغ."
                  : actionDialog === "twoFactor" ? "اربط تطبيق المصادقة ثم أكد الإعداد بالرمز."
                    : actionDialog === "manualEntry" ? "كل الحقول مطلوبة، والإدخال يُسجل كحدث استثنائي."
                      : "سيُبطل الرقم القديم ويصدر النظام ورقة بديلة."}
              </p>
            </div>
            <button type="button" className="btn shrink-0" onClick={() => actionDialogRef.current?.close()}>إغلاق</button>
          </header>

          {actionDialog === "resolveFlag" && <div>
            <label className="label" htmlFor="flag-resolution-note">سبب الإغلاق</label>
            <textarea id="flag-resolution-note" className="field min-h-24" value={actionForm.flagNote} onChange={(event) => setActionForm({ ...actionForm, flagNote: event.target.value })} minLength={3} maxLength={500} required />
          </div>}

          {actionDialog === "twoFactor" && <>
            {actionDialogBusy && <p className="text-sm text-muted">جارٍ تجهيز إعداد المصادقة...</p>}
            {twoFactorSetup && <>
              <div>
                <label className="label" htmlFor="two-factor-secret">مفتاح الإعداد</label>
                <input id="two-factor-secret" className="field font-mono" value={twoFactorSetup.secret} readOnly dir="ltr" onFocus={(event) => event.currentTarget.select()} />
                <p className="mt-1 text-sm text-muted">أضف المفتاح في تطبيق المصادقة، ثم أدخل الرمز الظاهر فيه.</p>
                <a className="mt-1 inline-block text-sm text-accent underline" href={twoFactorSetup.uri}>فتح تطبيق المصادقة</a>
              </div>
              {!recoveryCodes.length && <div>
                <label className="label" htmlFor="two-factor-code">رمز التحقق (6 أرقام)</label>
                <input id="two-factor-code" className="field" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={actionForm.twoFactorCode} onChange={(event) => setActionForm({ ...actionForm, twoFactorCode: event.target.value.replace(/\D/g, "").slice(0, 6) })} required />
              </div>}
            </>}
            {recoveryCodes.length > 0 && <div className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <h3 className="font-semibold text-amber-950">أكواد الاسترداد — احفظها الآن</h3>
              <p className="mt-1 text-sm text-amber-900">لن تظهر هذه الأكواد مرة أخرى.</p>
              <ul className="mt-3 grid grid-cols-2 gap-2 font-mono text-sm" dir="ltr">{recoveryCodes.map((code) => <li key={code} className="rounded-md bg-white px-2 py-1 text-center">{code}</li>)}</ul>
            </div>}
          </>}

          {actionDialog === "manualEntry" && <>
            <div>
              <label className="label">اللجنة</label>
              <OrgNodePicker
                label="اختيار اللجنة"
                nodes={committeePickerOptions}
                options={committeePickerOptions}
                value={actionForm.committeeId}
                onChange={(committeeId) => setActionForm({ ...actionForm, committeeId })}
                required
                placeholder="ابحث عن اللجنة أو موقعها"
              />
            </div>
            <div>
              <label className="label" htmlFor="manual-sheet-serial">الرقم التسلسلي للورقة</label>
              <input id="manual-sheet-serial" className="field" value={actionForm.sheetSerial} onChange={(event) => setActionForm({ ...actionForm, sheetSerial: event.target.value })} maxLength={64} required />
            </div>
            <div>
              <label className="label" htmlFor="manual-student-code">كود الطالب (8 أرقام)</label>
              <input id="manual-student-code" className="field" inputMode="numeric" pattern="[0-9]{8}" maxLength={8} value={actionForm.studentCode} onChange={(event) => setActionForm({ ...actionForm, studentCode: event.target.value.replace(/\D/g, "").slice(0, 8) })} required />
            </div>
            <div>
              <label className="label" htmlFor="manual-approved-by">معرّف رئيس اللجنة الموافق</label>
              <input id="manual-approved-by" className="field" value={actionForm.approvedBy} onChange={(event) => setActionForm({ ...actionForm, approvedBy: event.target.value })} maxLength={64} required />
            </div>
            <div>
              <label className="label" htmlFor="manual-entry-reason">سبب الإدخال اليدوي</label>
              <textarea id="manual-entry-reason" className="field min-h-24" value={actionForm.manualReason} onChange={(event) => setActionForm({ ...actionForm, manualReason: event.target.value })} minLength={3} maxLength={500} required />
            </div>
          </>}

          {actionDialog === "replaceSheet" && <>
            <div>
              <label className="label" htmlFor="replacement-old-serial">رقم الورقة المراد إبطالها</label>
              <input id="replacement-old-serial" className="field" value={actionForm.oldSerial} onChange={(event) => setActionForm({ ...actionForm, oldSerial: event.target.value })} maxLength={64} required />
            </div>
            <div>
              <label className="label" htmlFor="replacement-reason">سبب الاستبدال</label>
              <select id="replacement-reason" className="field" value={actionForm.replacementReason} onChange={(event) => setActionForm({ ...actionForm, replacementReason: event.target.value as "lost" | "damaged" })}>
                <option value="lost">ورقة مفقودة</option>
                <option value="damaged">ورقة تالفة</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="replacement-note">تفاصيل السبب</label>
              <textarea id="replacement-note" className="field min-h-24" value={actionForm.replacementNote} onChange={(event) => setActionForm({ ...actionForm, replacementNote: event.target.value })} minLength={3} maxLength={500} required />
            </div>
          </>}

          {actionDialogError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{actionDialogError}</p>}
          <footer className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
            <button type="button" className="btn" onClick={() => actionDialogRef.current?.close()}>إلغاء</button>
            {!(actionDialog === "twoFactor" && recoveryCodes.length > 0) && <button className="btn btn-primary" disabled={actionDialogBusy || (actionDialog === "twoFactor" && !twoFactorSetup)}>
              {actionDialogBusy ? "جارٍ التنفيذ..." : actionDialog === "resolveFlag" ? "إغلاق البلاغ"
                : actionDialog === "twoFactor" ? "تفعيل المصادقة"
                  : actionDialog === "manualEntry" ? "تسجيل الاستلام" : "إصدار البديل"}
            </button>}
          </footer>
        </form>
      </dialog>

      <details className="dashboard-disclosure no-print">
        <summary><span>سجل الطباعة</span><span>عدد الملفات: {printJobs.length}</span></summary>
      <section className="card space-y-3" aria-label="وظائف الطباعة">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-bold">ملفات اللجان</h2>
            <p className="text-sm text-muted">أنشئ ملفات الطباعة أو تابع الملفات السابقة.</p>
          </div>
          <button className="btn btn-primary" onClick={() => void createCommitteePrintJobs()} disabled={printBusy}>
            {printBusy ? "جارٍ التجهيز..." : "إنشاء PDF لكل اللجان"}
          </button>
        </div>
        {printJobMsg && <p role="status" className="text-sm text-success">{printJobMsg}</p>}
        {printJobs.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-muted"><tr><th className="p-2 text-start">اللجنة</th><th className="p-2 text-start">الحالة</th><th className="p-2 text-start">التقدم</th><th className="p-2 text-start">الملف</th><th /></tr></thead>
              <tbody>
                {printJobs.map((job) => (
                  <tr key={job.id} className="border-t border-border">
                    <td className="p-2">{job.committee_name ?? (job.kind === "venue_zip" ? "حزمة المقر" : "-")}</td>
                    <td className={`p-2 ${job.status === "failed" ? "text-danger" : job.status === "completed" ? "text-success" : "text-warn"}`}>{job.status === "queued" ? "في الانتظار" : job.status === "running" ? "قيد التنفيذ" : job.status === "completed" ? "مكتملة" : `فشلت: ${job.error ?? ""}`}</td>
                    <td className="p-2"><div className="h-2 w-32 overflow-hidden rounded-full bg-border"><div className="h-full bg-brand-500 transition-all" style={{ width: `${job.progress}%` }} /></div><span className="mt-1 block text-xs text-muted">{job.progress}% · {job.completed_items}/{job.total_items}</span></td>
                    <td className="p-2">{job.filename ? `${job.filename}${job.size_bytes ? ` · ${Math.max(1, Math.round(job.size_bytes / 1024))} KB` : ""}` : "-"}</td>
                    <td className="p-2 no-print">
                      {job.status === "failed" && <button className="btn" onClick={() => void retryPrintJob(job.id)} disabled={printBusy}>إعادة المحاولة</button>}
                      {job.status === "completed" && <a className="btn" href={`/api/admin/print-jobs/${encodeURIComponent(job.id)}/download`} download>تنزيل</a>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="text-sm text-muted">لا توجد وظائف طباعة بعد.</p>}
      </section>
      </details>

      <details className="dashboard-disclosure">
        <summary><span>حالة اللجان</span><span>{d.committees.length} لجنة</span></summary>
      <section className="grid gap-3 md:grid-cols-3" aria-label="اللجان">
        {d.committees.map((c) => (
          <div key={c.id} className="card space-y-1">
            <h2 className="font-bold">{c.name} {c.closed_at ? <span className="text-sm text-success">· مغلقة</span> : <span className="text-sm text-warn">· مفتوحة</span>}</h2>
            <p className="text-sm text-muted">مربوط {c.bound} · مُسلَّم {c.submitted} · كنترول {c.control} · تصحيح {c.grading}</p>
            <p className={`text-sm ${c.open_flags ? "text-danger" : "text-success"}`}>بلاغات مفتوحة: {c.open_flags}</p>
          </div>
        ))}
      </section>
      </details>

      <details className="dashboard-disclosure">
        <summary><span>التحليلات</span><span>المحافظات ومراحل الامتحان</span></summary>
      <section className="card" aria-label="خريطة محافظات البلاغات">
        <h2 className="mb-3 font-bold">البلاغات حسب المحافظة</h2>
        {d.heatmap?.length ? (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {d.heatmap.map((governorate) => {
              const level = governorate.open_flags >= 10 ? "bg-danger/20 border-danger/50"
                : governorate.open_flags >= 3 ? "bg-warn/15 border-warn/50"
                  : governorate.open_flags > 0 ? "bg-brand-500/10 border-brand-500/40"
                    : "border-border";
              return (
                <a
                  key={governorate.governorate_id}
                  className={`rounded-xl border p-3 ${level}`}
                  href={`/dashboard/reconciliation?examId=${encodeURIComponent(d.exam.id)}&governorate=${encodeURIComponent(governorate.governorate_id)}`}
                >
                  <h3 className="font-semibold">{governorate.governorate_name}</h3>
                  <p className="mt-1 text-sm text-muted">{governorate.committee_count} لجنة · {governorate.open_flags} بلاغًا مفتوحًا</p>
                </a>
              );
            })}
          </div>
        ) : <p className="text-sm text-muted">لا توجد محافظات محددة ضمن نطاق هذا الامتحان.</p>}
      </section>

      <section className="card" aria-label="التقدم">
        <h2 className="mb-2 font-bold">التقدم عبر المراحل</h2>
        <div className="h-64" dir="ltr"><ResponsiveContainer width="100%" height="100%"><BarChart data={d.committees}><CartesianGrid stroke="#EEF2F7" /><XAxis dataKey="name" stroke="#667085" /><YAxis stroke="#667085" allowDecimals={false} /><Tooltip contentStyle={{ background: "#FFFFFF", border: "1px solid #DDE5EF", color: "#142033" }} /><Legend />
          <Bar dataKey="bound" name="مربوط" fill="#2563EB" /><Bar dataKey="submitted" name="مُسلَّم" fill="#D97706" /><Bar dataKey="control" name="كنترول" fill="#16866B" /><Bar dataKey="grading" name="تصحيح" fill="#7C3AED" /></BarChart></ResponsiveContainer></div>
      </section>
      </details>

      <details className="dashboard-disclosure">
        <summary><span>البلاغات والأحداث</span><span>{openFlags.length} بلاغ مفتوح · {d.eventCount} حدث</span></summary>
      <section className="card" aria-label="البلاغات">
        <h2 className="mb-2 font-bold">البلاغات ({openFlags.length} مفتوح)</h2>
        <div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-muted"><tr><th className="p-2 text-start">النوع</th><th className="p-2 text-start">الخطورة</th><th className="p-2 text-start">الورقة</th><th className="p-2 text-start">اللجنة</th><th className="p-2 text-start">الحالة</th><th /></tr></thead><tbody>
          {d.flags.map((f) => (<tr key={f.id} className="border-t border-border"><td className="p-2">{f.type}</td><td className={`p-2 ${SEV[f.severity]}`}>{f.severity}</td><td className="p-2 font-mono" dir="ltr">{f.serial ?? "-"}</td><td className="p-2">{f.committee_id ?? "-"}</td><td className="p-2">{f.status}</td><td className="p-2 no-print">{f.status === "open" && <button className="btn !min-h-11" onClick={() => resolve(f.id)}>إغلاق</button>}</td></tr>))}
          {!d.flags.length && <tr><td colSpan={6} className="p-3 text-muted">لا توجد بلاغات.</td></tr>}
        </tbody></table></div>
      </section>

      <section className="grid gap-3 md:grid-cols-2">
        <div className="card"><h2 className="mb-2 font-bold">كشف الشذوذ</h2>{d.anomalies.length ? <ul className="space-y-1 text-sm">{d.anomalies.map((a, i) => <li key={i} className={SEV[a.severity]}>{RULE[a.rule] ?? a.rule} · {a.committee_id ?? "-"} · {JSON.stringify(a.detail)}</li>)}</ul> : <p className="text-sm text-muted">لا شذوذ حتى الآن.</p>}</div>
        <div className="card"><h2 className="mb-2 font-bold">آخر الأحداث ({d.eventCount})</h2><ul className="max-h-56 space-y-1 overflow-auto text-sm">{d.timeline.map((t, i) => <li key={i} className="flex justify-between gap-2"><span dir="ltr" className="font-mono text-muted">{t.ts.slice(11, 19)}</span><span>{t.committee_id}</span><span>{t.stage}{t.result ? ` · ${t.result}` : ""}</span></li>)}</ul></div>
      </section>
      </details>
      <section className="card no-print flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-bold">مفتاح الإجابة والتصحيح</h2><p className="text-sm text-muted">يدخل الكنترول مفتاح كل نموذج من شاشته المخصصة؛ المقالي للمراجعة اليدوية.</p></div>
        <a className="btn btn-primary" href="/control/answer-key">فتح شاشة الكنترول</a>
      </section>
      <p className="text-sm text-muted">درجات محسوبة: {d.grades.n} · آخر تحديث {d.at.slice(11, 19)}</p>
    </div>
    </AppShell>
  );
}
