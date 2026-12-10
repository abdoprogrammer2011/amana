"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";

type ArchiveKind = "exam_operations" | "training" | "user_account" | "committee" | "location" | "whole_exam";
type Target = { id: string; name?: string; display_name?: string; username?: string; location_name?: string; node_type?: string; ancestor_ids?: string[]; committee_count?: number; sheet_count?: number };
type Preview = {
  items: { target: { id: string; label: string }; counts: Record<string, number> }[];
  counts: Record<string, number>;
  affectedExams: { id: string; name: string }[];
};
type Archive = {
  id: string;
  kind: ArchiveKind;
  target_id: string;
  target_label: string;
  status: "archived" | "restored" | "purged";
  reason: string;
  counts: Record<string, number>;
  created_by_name: string;
  created_by_role: string;
  created_at: string;
  restored_by_name: string | null;
  restored_at: string | null;
  purged_by_name: string | null;
  purged_at: string | null;
};

const KINDS: { value: ArchiveKind; label: string; target: string; hint: string }[] = [
  { value: "exam_operations", label: "بيانات التشغيل فقط", target: "exams", hint: "يحذف الأوراق والنتائج ومحاضر التشغيل، ويُبقي الامتحان في القائمة" },
  { value: "training", label: "جلسات التدريب", target: "exams", hint: "جلسات التدريب التابعة للامتحان المحدد" },
  { value: "user_account", label: "حساب مستخدم", target: "users", hint: "تعطيل الحساب وإزالة بيانات الدخول مع حفظ إمكانية استعادته" },
  { value: "committee", label: "لجنة", target: "committees", hint: "بيانات اللجنة في كل الامتحانات المرتبطة بها" },
  { value: "location", label: "موقع إداري", target: "locations", hint: "الموقع وكل ما يتبعه من مواقع ولجان" },
  { value: "whole_exam", label: "الامتحان بالكامل", target: "exams", hint: "يحذف الامتحان وبياناته التشغيلية؛ تبقى أدلة العهدة والتدقيق" },
];

const KIND_LABELS: Record<ArchiveKind, string> = Object.fromEntries(KINDS.map((kind) => [kind.value, kind.label])) as Record<ArchiveKind, string>;
const COUNT_LABELS: Record<string, string> = {
  exams: "امتحانات",
  sheets: "أوراق إجابة",
  bindings: "بيانات ربط",
  fingerprints: "بصمات أوراق",
  custody_events: "أحداث عهدة محفوظة",
  flags: "ملاحظات",
  receipts: "إيصالات",
  committee_closures: "إغلاقات لجان",
  grades: "درجات",
  committee_distribution_events: "عمليات توزيع",
  print_jobs: "مهام طباعة",
  print_artifacts: "ملفات طباعة",
  sheet_replacements: "سجلات استبدال محفوظة",
  manual_entry_events: "إدخالات يدوية محفوظة",
  training_sessions: "جلسات تدريب",
  exam_committee_summary: "ملخصات",
  sheet_layouts: "تصميمات أوراق",
  sheet_templates: "قوالب",
  exam_venue_assignments: "تخصيصات مقرات",
  exam_committees: "ارتباطات اللجان",
  committee_serial_ranges: "نطاقات أرقام",
  committees: "لجان",
  org_nodes: "مواقع إدارية",
  user_committee_assignments: "تكليفات مستخدمين",
  accounts: "حسابات",
  users_exam_links: "ارتباطات حسابات بالامتحان",
  committee_exam_links: "ارتباطات اللجان بالامتحان",
  admin_audit_links: "روابط سجل الإدارة",
  offline_event_links: "روابط المزامنة",
};

const ERROR_LABELS: Record<string, string> = {
  target_not_found: "العنصر المحدد لم يعد موجودًا",
  invalid_archive_target: "اختر نوع البيانات والعنصر المطلوب",
  invalid_archive_targets: "اختر من عنصر إلى 50 عنصرًا مختلفًا",
  overlapping_targets: "لا يمكن تحديد موقع وموقع تابع له معًا؛ اختر أحدهما فقط",
  location_covered_by_selection: "هذا الموقع تابع لنطاق محدد بالفعل وسيشمله الأرشيف",
  invalid_target_type: "نوع البيانات غير مدعوم",
  invalid_reason: "اكتب سببًا من 3 إلى 500 حرف",
  nothing_to_archive: "لا توجد بيانات لأرشفتها",
  protected_admin_in_scope: "انقل حسابات المسؤولين خارج هذا النطاق قبل أرشفته",
  scope_tree_missing: "تعذر قراءة شجرة الموقع الإداري",
  archive_not_found: "نسخة الأرشيف غير موجودة",
  archive_not_restorable: "هذه النسخة لم تعد قابلة للاستعادة",
  archive_already_purged: "تم حذف نسخة الاستعادة نهائيًا من قبل",
  archive_not_purgeable: "لا يمكن حذف نسخة الاستعادة بعد استعادتها؛ أرشف العنصر مرة أخرى أولًا",
  archive_purge_policy_missing: "لم يُحذف الأرشيف لأن قاعدة البيانات لم تطبق ترحيل الحذف النهائي. شغّل npm run migrate على قاعدة البيانات نفسها ثم أعد المحاولة",
  restore_dependencies_missing: "استعد الامتحان أو الموقع المرتبط أولًا",
  archived_account_changed: "الحساب المؤرشف تغير؛ لا يمكن استعادته بأمان",
  username_in_use: "اسم المستخدم مستخدم حاليًا؛ حرر الاسم ثم أعد المحاولة",
  confirmation_required: "اكتب عبارة التأكيد كما تظهر",
  server_error: "تعذر تنفيذ الطلب. أعد المحاولة",
};

const NUMBER = new Intl.NumberFormat("ar-EG", { numberingSystem: "latn" });
const DATE = new Intl.DateTimeFormat("ar-EG", { dateStyle: "medium", timeStyle: "short" });

async function readJson(response: Response) {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "server_error");
  return body;
}

function targetLabel(target: Target) {
  return target.display_name
    ? `${target.display_name} — ${target.username}`
    : target.location_name
      ? `${target.name} — ${target.location_name}`
      : target.name
        ? `${target.name}${target.sheet_count ? ` — ${NUMBER.format(target.sheet_count)} ورقة` : ""}`
        : target.id;
}

export default function DataManagementPage() {
  const [authorized, setAuthorized] = useState(false);
  const [superAdmin, setSuperAdmin] = useState(false);
  const [kind, setKind] = useState<ArchiveKind>("whole_exam");
  const [search, setSearch] = useState("");
  const [targets, setTargets] = useState<Target[]>([]);
  const [selectedTargets, setSelectedTargets] = useState<Target[]>([]);
  const [targetPage, setTargetPage] = useState(1);
  const [hasMoreTargets, setHasMoreTargets] = useState(false);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const targetLoadInFlight = useRef(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [archives, setArchives] = useState<Archive[]>([]);
  const [archivePage, setArchivePage] = useState(1);
  const [hasMoreArchives, setHasMoreArchives] = useState(false);
  const [archiveSearch, setArchiveSearch] = useState("");
  const [reason, setReason] = useState("");
  const [confirmText, setConfirmText] = useState("");
  const [pendingAction, setPendingAction] = useState<"archive" | "restore" | "purge" | null>(null);
  const [pendingArchive, setPendingArchive] = useState<Archive | null>(null);
  const [credentials, setCredentials] = useState<{ username: string; password: string }[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const selectedKind = useMemo(() => KINDS.find((item) => item.value === kind)!, [kind]);

  const loadTargets = useCallback(async (page: number, append: boolean, query = search) => {
    if (targetLoadInFlight.current) return;
    targetLoadInFlight.current = true;
    setLoadingTargets(true);
    try {
      const result = await readJson(await fetch(
        `/api/admin/data?target=${selectedKind.target}&q=${encodeURIComponent(query)}&page=${page}&pageSize=40`,
      ));
      setTargets((current) => {
        const byId = new Map<string, Target>();
        for (const target of append ? [...current, ...result.items] : result.items) {
          byId.set(target.id, target);
        }
        return [...byId.values()];
      });
      setTargetPage(page);
      setHasMoreTargets(result.hasMore);
    } catch (cause) {
      setError(ERROR_LABELS[cause instanceof Error ? cause.message : ""] ?? "تعذر تحميل العناصر");
    } finally {
      targetLoadInFlight.current = false;
      setLoadingTargets(false);
    }
  }, [search, selectedKind.target]);

  const loadArchives = useCallback(async (page = 1, append = false) => {
    const result = await readJson(await fetch(
      `/api/admin/data?target=archives&q=${encodeURIComponent(archiveSearch)}&page=${page}&pageSize=20`,
    ));
    setArchives((current) => append ? [...current, ...result.archives] : result.archives);
    setArchivePage(page);
    setHasMoreArchives(page * result.pageSize < result.total);
  }, [archiveSearch]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const result = await readJson(await fetch("/api/auth/me"));
        const role = result.user?.role;
        if (!["admin", "super_admin"].includes(role)) {
          window.location.replace("/dashboard");
          return;
        }
        if (!active) return;
        setSuperAdmin(role === "super_admin");
        setAuthorized(true);
      } catch {
        window.location.replace("/login");
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!authorized) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const result = await readJson(await fetch(
          `/api/admin/data?target=${selectedKind.target}&q=${encodeURIComponent(search)}&page=1&pageSize=40`,
        ));
        if (!active) return;
        setTargets([...new Map<string, Target>(
          result.items.map((target: Target) => [target.id, target]),
        ).values()]);
        setTargetPage(1);
        setHasMoreTargets(result.hasMore);
      } catch (cause) {
        if (active) setError(ERROR_LABELS[cause instanceof Error ? cause.message : ""] ?? "تعذر تحميل العناصر");
      }
    }, search ? 220 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [authorized, search, selectedKind.target]);

  useEffect(() => {
    if (!authorized || !superAdmin) return;
    void loadArchives().catch((cause) => setError(ERROR_LABELS[cause instanceof Error ? cause.message : ""] ?? "تعذر تحميل الأرشيف"));
  }, [authorized, superAdmin, loadArchives]);

  useEffect(() => {
    if (!authorized || !selectedTargets.length) {
      setPreview(null);
      return;
    }
    setPreview(null);
    let active = true;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await readJson(await fetch("/api/admin/data", {
          method: "POST",
          headers: { "content-type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            action: "preview",
            kind,
            targetIds: selectedTargets.map((target) => target.id),
          }),
        }));
        if (active) setPreview(result);
      } catch (cause) {
        if (active) {
          setPreview(null);
          setError(ERROR_LABELS[cause instanceof Error ? cause.message : ""] ?? "تعذر فحص أثر العملية");
        }
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [authorized, kind, selectedTargets]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (pendingAction && !dialog.open) dialog.showModal();
    if (!pendingAction && dialog.open) dialog.close();
  }, [pendingAction]);

  function startArchive() {
    if (!preview || !selectedTargets.length) return;
    setPendingArchive(null);
    setConfirmText("");
    setPendingAction("archive");
  }

  function toggleTarget(target: Target, checked: boolean) {
    if (!checked) {
      setSelectedTargets((current) => current.filter((item) => item.id !== target.id));
      setError("");
      return;
    }

    if (kind === "location" && selectedTargets.some((selected) => target.ancestor_ids?.includes(selected.id))) {
      setError("location_covered_by_selection");
      return;
    }

    const descendants = kind === "location"
      ? selectedTargets.filter((selected) => selected.ancestor_ids?.includes(target.id))
      : [];
    if (selectedTargets.length - descendants.length >= 50) {
      setError("invalid_archive_targets");
      return;
    }
    if (descendants.length) setNotice("تم اختيار النطاق الأعلى وسيشمل المواقع التابعة المحددة");
    setSelectedTargets([
      ...selectedTargets.filter((selected) => !descendants.includes(selected)),
      target,
    ]);
    setError("");
  }

  function selectVisibleTargets() {
    const candidates = [...new Map(
      [...selectedTargets, ...targets].map((target) => [target.id, target]),
    ).values()];
    const nonOverlapping = kind === "location"
      ? candidates.filter((target) => !candidates.some((ancestor) =>
        ancestor.id !== target.id && target.ancestor_ids?.includes(ancestor.id),
      ))
      : candidates;
    if (nonOverlapping.length < candidates.length) {
      setNotice("تم ضم المواقع التابعة إلى النطاق الأعلى لتجنب تكرار الأرشفة");
    }
    if (nonOverlapping.length > 50) setNotice("تم تحديد أول 50 عنصرًا؛ أكمل في عملية أخرى");
    setSelectedTargets(nonOverlapping.slice(0, 50));
    setError("");
  }

  function startArchiveAction(action: "restore" | "purge", archive: Archive) {
    setPendingArchive(archive);
    setConfirmText("");
    setPendingAction(action);
  }

  async function submitAction() {
    if (!pendingAction) return;
    setBusy(true);
    setError("");
    setNotice("");
    setCredentials([]);
    let completed = false;
    try {
      let result: { archives?: unknown[]; credentials?: { username: string; password: string }[] };
      if (pendingAction === "archive") {
        if (!preview) throw new Error("invalid_archive_target");
        result = await readJson(await fetch("/api/admin/data", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "archive", kind, targetIds: selectedTargets.map((target) => target.id), reason }),
        }));
        completed = true;
        setNotice(`تمت أرشفة ${NUMBER.format(result.archives?.length ?? 0)} عناصر`);
        setSelectedTargets([]);
        setReason("");
      } else {
        const action = pendingAction;
        const archive = pendingArchive;
        if (!archive) return;
        result = await readJson(await fetch("/api/admin/data", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            archiveId: archive.id,
            ...(action === "purge" ? { confirmation: "حذف نهائي" } : {}),
          }),
        }));
        completed = true;
        if (action === "restore") {
          setCredentials(result.credentials ?? []);
          setNotice(result.credentials?.length ? "تمت الاستعادة. بيانات الدخول المؤقتة تظهر مرة واحدة" : "تمت الاستعادة");
        } else {
          setNotice("تم الحذف النهائي. أزيلت نسخة الاستعادة من القائمة وبقي سجل العهدة والتدقيق");
        }
      }
      setPendingAction(null);
      setPendingArchive(null);
      setConfirmText("");
      if (pendingAction === "archive") await loadTargets(1, false);
      if (superAdmin) await loadArchives();
    } catch (cause) {
      const code = cause instanceof Error ? cause.message : "";
      setError(completed
        ? "تمت العملية، لكن تعذر تحديث القائمة. حدّث الصفحة للتحقق من الحالة"
        : ERROR_LABELS[code] ?? "تعذر تنفيذ العملية");
      if (completed) {
        setPendingAction(null);
        setPendingArchive(null);
      }
    } finally {
      setBusy(false);
    }
  }

  const confirmationPhrase = pendingAction === "purge"
      ? "حذف نهائي"
      : pendingAction === "restore"
        ? "استعادة"
        : "أرشفة";
  const previewCounts = preview ? Object.entries(preview.counts).filter(([, count]) => count > 0) : [];
  const emptyPreviewItems = preview?.items.filter((item) =>
    Object.values(item.counts).every((count) => count === 0),
  ) ?? [];
  const archivesFiltered = archives;

  return (
    <AppShell active="data" title="إدارة البيانات" eyebrow="الإدارة">
      <div className="mx-auto max-w-[1440px] space-y-6">
        <section className="card">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 className="text-xl text-[#142033]">أرشفة بيانات المنصة</h2>
              <p className="mt-1 max-w-3xl text-sm text-muted">
                اختر نوع البيانات والعنصر، راجع الأثر، ثم أرشفه. الأرشفة قابلة للاستعادة بواسطة مدير المنصة.
              </p>
            </div>
            <p className="rounded-xl border border-blue-100 bg-blue-50/70 px-4 py-2 text-sm text-blue-950">
              سجل العهدة والتدقيق لا يُحذفان
            </p>
          </div>

          <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(300px,0.9fr)_minmax(0,1.3fr)]">
            <div className="space-y-4">
              <div>
                <label className="label" htmlFor="archive-kind">نوع البيانات</label>
                <select
                  id="archive-kind"
                  className="field"
                  value={kind}
                  onChange={(event) => {
                    setKind(event.target.value as ArchiveKind);
                    setSelectedTargets([]);
                    setPreview(null);
                    setSearch("");
                    setError("");
                  }}
                >
                  {KINDS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
                <p className="mt-1 text-sm text-muted">{selectedKind.hint}</p>
              </div>

              <div>
                <label className="label" htmlFor="target-search">بحث</label>
                <input
                  id="target-search"
                  className="field"
                  dir="auto"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="اكتب اسمًا أو رقمًا"
                  autoComplete="off"
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-3">
                  <label className="label mb-0" id="archive-target-label">العناصر</label>
                  <span className="text-xs text-muted">{NUMBER.format(selectedTargets.length)} محدد</span>
                </div>
                <p className="mt-1 text-xs text-muted">يمكنك تحديد عدة عناصر، حتى 50 عنصرًا في العملية الواحدة</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button
                    className="btn"
                    type="button"
                    onClick={selectVisibleTargets}
                    disabled={!targets.length || busy || selectedTargets.length >= 50}
                  >
                    اختيار الظاهر
                  </button>
                  <button
                    className="btn"
                    type="button"
                    onClick={() => setSelectedTargets([])}
                    disabled={!selectedTargets.length || busy}
                  >
                    إلغاء التحديد
                  </button>
                </div>
                <div
                  className="mt-2 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white/70"
                  role="group"
                  aria-labelledby="archive-target-label"
                >
                  {targets.map((target) => {
                    const checked = selectedTargets.some((selected) => selected.id === target.id);
                    return (
                      <label key={target.id} className="flex cursor-pointer items-start gap-3 border-b border-slate-100 px-3 py-2.5 last:border-b-0 hover:bg-slate-50">
                        <input
                          className="mt-1"
                          type="checkbox"
                          checked={checked}
                          disabled={busy || (
                            !checked &&
                            selectedTargets.length >= 50 &&
                            !(kind === "location" && selectedTargets.some((selected) => selected.ancestor_ids?.includes(target.id)))
                          )}
                          onChange={(event) => {
                            toggleTarget(target, event.target.checked);
                          }}
                        />
                        <span className="min-w-0 break-words text-sm text-[#26364B]" dir="auto">{targetLabel(target)}</span>
                      </label>
                    );
                  })}
                  {!targets.length && <p className="px-3 py-4 text-sm text-muted">لا توجد عناصر مطابقة</p>}
                </div>
                {hasMoreTargets && (
                  <button
                    className="btn mt-2 w-full"
                    type="button"
                    onClick={() => void loadTargets(targetPage + 1, true)}
                    disabled={busy || loadingTargets}
                  >
                    {loadingTargets ? "جارٍ التحميل…" : "عرض عناصر إضافية"}
                  </button>
                )}
                {selectedTargets.length > 0 && (
                  <ul className="mt-3 max-h-36 space-y-1 overflow-y-auto rounded-xl bg-slate-50/80 p-2 text-sm">
                    {selectedTargets.map((target) => (
                      <li key={target.id} className="flex items-start justify-between gap-2">
                        <span className="min-w-0 break-words text-muted" dir="auto">{targetLabel(target)}</span>
                        <button
                          className="shrink-0 rounded px-2 text-muted hover:bg-white hover:text-text"
                          type="button"
                          aria-label={`إزالة ${targetLabel(target)} من التحديد`}
                          onClick={() => setSelectedTargets((current) => current.filter((item) => item.id !== target.id))}
                        >
                          إزالة
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {selectedTargets.length > 0 && (
                <div>
                  <label className="label" htmlFor="archive-reason">سبب الأرشفة</label>
                  <textarea
                    id="archive-reason"
                    className="field min-h-24 resize-y"
                    dir="auto"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={500}
                    placeholder="اكتب سببًا واضحًا للرجوع إليه"
                  />
                </div>
              )}
            </div>

            <div className="rounded-2xl border border-slate-200/80 bg-white/70 p-4 sm:p-5">
              <h3 className="text-lg text-[#142033]">مراجعة الأثر</h3>
              {!selectedTargets.length && (
                <p className="mt-3 text-sm text-muted">حدد عنصرًا أو أكثر لعرض إجمالي البيانات التي ستتأثر</p>
              )}
              {selectedTargets.length > 0 && !preview && !error && (
                <p className="mt-3 text-sm text-muted" role="status">جارٍ حساب البيانات المرتبطة…</p>
              )}
              {selectedTargets.length > 0 && !preview && error && (
                <p className="mt-3 text-sm text-red-700" role="alert">{ERROR_LABELS[error] ?? error}</p>
              )}
              {preview && (
                <>
                  <p className="mt-2 break-words font-semibold text-[#142033]">
                    {NUMBER.format(preview.items.length)} عناصر محددة
                  </p>
                  {preview.affectedExams.length > 0 && (
                    <p className="mt-1 text-sm text-muted">
                      ستتأثر بيانات اللجان عبر {NUMBER.format(preview.affectedExams.length)} امتحانًا
                    </p>
                  )}
                  {emptyPreviewItems.length > 0 && (
                    <p className="mt-2 text-sm text-amber-800" role="status">
                      {NUMBER.format(emptyPreviewItems.length)} من العناصر المحددة لا تحتوي بيانات قابلة للأرشفة؛ أزلها من التحديد
                    </p>
                  )}
                  <ul className="mt-3 max-h-32 space-y-1 overflow-y-auto rounded-xl bg-white/70 p-3 text-sm text-muted">
                    {preview.items.map((item) => <li key={item.target.id} className="break-words">{item.target.label}</li>)}
                  </ul>
                  <dl className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {previewCounts.map(([key, count]) => (
                      <div key={key} className="rounded-xl border border-slate-200/70 bg-white/80 px-3 py-2">
                        <dt className="text-xs text-muted">{COUNT_LABELS[key] ?? key}</dt>
                        <dd className="mt-1 text-lg tabular-nums text-[#142033]">{NUMBER.format(count)}</dd>
                      </div>
                    ))}
                    {previewCounts.length === 0 && <p className="col-span-full text-sm text-muted">لا توجد بيانات مرتبطة بهذا الاختيار</p>}
                  </dl>
                  {preview.affectedExams.length > 0 && (
                    <details className="mt-4">
                      <summary>الامتحانات المتأثرة</summary>
                      <ul className="max-h-40 overflow-auto py-2 text-sm text-muted">
                        {preview.affectedExams.map((exam) => <li key={exam.id} className="py-1">{exam.name}</li>)}
                      </ul>
                    </details>
                  )}
                  <button
                    className="btn btn-primary mt-5 w-full sm:w-auto"
                    type="button"
                    onClick={startArchive}
                    disabled={busy || !preview.items.length || emptyPreviewItems.length > 0 || previewCounts.length === 0 || reason.trim().length < 3}
                  >
                    أرشفة البيانات المحددة
                  </button>
                </>
              )}
            </div>
          </div>
          {error && <p className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">{ERROR_LABELS[error] ?? error}</p>}
          {notice && <p className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" role="status">{notice}</p>}
          {credentials.length > 0 && (
            <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4">
              <p className="font-semibold text-amber-950">احفظ بيانات الدخول الآن؛ لن تظهر مرة أخرى</p>
              <ul className="mt-2 space-y-2 text-sm">
                {credentials.map((credential) => (
                  <li key={credential.username} className="grid gap-1 sm:grid-cols-2">
                    <span>اسم المستخدم: <bdi dir="ltr">{credential.username}</bdi></span>
                    <span>كلمة المرور المؤقتة: <bdi dir="ltr">{credential.password}</bdi></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        {superAdmin && (
          <section className="card">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-xl text-[#142033]">الأرشيف والاستعادة</h2>
                <p className="mt-1 text-sm text-muted">هذه القائمة متاحة لمدير المنصة فقط</p>
              </div>
              <div className="w-full sm:max-w-xs">
                <label className="label" htmlFor="archive-search">بحث في الأرشيف</label>
                <input id="archive-search" className="field" dir="auto" value={archiveSearch} onChange={(event) => setArchiveSearch(event.target.value)} />
              </div>
            </div>

            <div className="mt-5 space-y-3">
              {archivesFiltered.map((archive) => (
                <article key={archive.id} className="rounded-2xl border border-slate-200/80 bg-white/75 p-4">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="break-words font-semibold text-[#142033]">{archive.target_label}</h3>
                        <span className={`rounded-lg px-2.5 py-1 text-xs ${archive.status === "archived" ? "bg-blue-50 text-blue-900" : archive.status === "restored" ? "bg-emerald-50 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>
                          {archive.status === "archived" ? "مؤرشف" : archive.status === "restored" ? "مستعاد" : "حُذفت نسخة الاستعادة"}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-muted">
                        {KIND_LABELS[archive.kind]} · {archive.created_by_name} · {DATE.format(new Date(archive.created_at))}
                      </p>
                      <p className="mt-2 text-sm text-[#344054]">{archive.reason}</p>
                      <p className="mt-1 break-all text-xs text-muted"><bdi dir="ltr">{archive.id}</bdi></p>
                    </div>
                    <div className="flex shrink-0 flex-wrap gap-2">
                      {archive.status === "archived" && (
                        <button className="btn" type="button" onClick={() => startArchiveAction("restore", archive)} disabled={busy}>استعادة</button>
                      )}
                      {archive.status === "archived" && (
                        <button className="btn btn-danger" type="button" onClick={() => startArchiveAction("purge", archive)} disabled={busy}>حذف نهائي</button>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                    {Object.entries(archive.counts).filter(([, count]) => count > 0).slice(0, 7).map(([key, count]) => (
                      <span key={key}>{COUNT_LABELS[key] ?? key}: {NUMBER.format(count)}</span>
                    ))}
                  </div>
                </article>
              ))}
              {archivesFiltered.length === 0 && <p className="py-6 text-center text-sm text-muted">لا توجد نسخ أرشيف مطابقة</p>}
            </div>
            {hasMoreArchives && (
              <button className="btn mt-4 w-full sm:w-auto" type="button" onClick={() => void loadArchives(archivePage + 1, true)} disabled={busy}>
                عرض سجلات أقدم
              </button>
            )}
          </section>
        )}
      </div>

      <dialog
        ref={dialogRef}
        className="app-action-dialog"
        onCancel={(event) => {
          event.preventDefault();
          if (!busy) setPendingAction(null);
        }}
      >
        <div className="space-y-4">
          <div>
            <h2 className="text-xl text-[#142033]">
              {pendingAction === "archive" ? "تأكيد أرشفة البيانات" : pendingAction === "restore" ? "تأكيد استعادة البيانات" : "حذف البيانات نهائيًا"}
            </h2>
            <p className="mt-2 break-words text-sm text-muted">
              {pendingAction === "archive"
                ? `${NUMBER.format(selectedTargets.length)} عناصر من نوع ${selectedKind.label}`
                : pendingArchive?.target_label}
            </p>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
            {pendingAction === "purge"
              ? "سيُحذف العنصر ونسخة استعادته من قائمة الأرشيف نهائيًا. ستبقى سجلات العهدة والتدقيق، وتُحفظ إحالات الحسابات بصورة مجهولة عند الحاجة."
              : pendingAction === "restore"
                ? "ستعود البيانات إلى المنصة. حسابات المستخدمين المستعادة تحصل على كلمات مرور مؤقتة جديدة."
                : "ستختفي البيانات المحددة من التشغيل حتى يستعيدها مدير المنصة."}
          </div>
          {pendingAction === "archive" && (
            <div>
              <label className="label" htmlFor="confirm-reason">سبب الأرشفة</label>
              <p id="confirm-reason" className="mb-2 text-sm text-muted">{reason.trim()}</p>
            </div>
          )}
          <div>
            <label className="label" htmlFor="confirm-phrase">اكتب «{confirmationPhrase}» للمتابعة</label>
            <input id="confirm-phrase" className="field" value={confirmText} onChange={(event) => setConfirmText(event.target.value)} autoComplete="off" />
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-start">
            <button className="btn" type="button" onClick={() => setPendingAction(null)} disabled={busy}>إلغاء</button>
            <button
              className={pendingAction === "purge" ? "btn btn-danger" : "btn btn-primary"}
              type="button"
              onClick={() => void submitAction()}
              disabled={busy || confirmText.trim() !== confirmationPhrase || (pendingAction === "archive" && reason.trim().length < 3)}
            >
              {busy
                ? pendingAction === "purge"
                  ? "جارٍ الحذف النهائي…"
                  : pendingAction === "restore"
                    ? "جارٍ الاستعادة…"
                    : "جارٍ الأرشفة…"
                : pendingAction === "purge"
                  ? "حذف نهائي"
                  : pendingAction === "restore"
                    ? "استعادة البيانات"
                    : "تأكيد الأرشفة"}
            </button>
          </div>
        </div>
      </dialog>
    </AppShell>
  );
}
