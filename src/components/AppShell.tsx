"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";

type NavKey = "dashboard" | "platform" | "data" | "reconciliation" | "report" | "control";

const NAV: { key: NavKey; label: string; href: string; roles?: string[] }[] = [
  { key: "dashboard", label: "المتابعة", href: "/dashboard" },
  { key: "platform", label: "المنصة", href: "/platform", roles: ["super_admin", "admin", "governorate_admin", "directorate_admin", "venue_admin"] },
  { key: "data", label: "إدارة البيانات", href: "/admin/data", roles: ["super_admin", "admin"] },
  { key: "reconciliation", label: "المصالحة", href: "/dashboard/reconciliation" },
  { key: "report", label: "التقرير", href: "/dashboard/report" },
  { key: "control", label: "الكنترول", href: "/control/answer-key", roles: ["control", "admin", "super_admin"] },
];

const ROLE_NAMES: Record<string, string> = {
  super_admin: "مدير المنصة",
  admin: "مدير الامتحان",
  governorate_admin: "مدير محافظة",
  directorate_admin: "مدير إدارة",
  venue_admin: "مدير مقر",
  control: "كنترول",
  grader: "مصحح",
  committee_head: "رئيس لجنة",
  observer: "ملاحظ",
};

export function AppShell({
  active,
  title,
  eyebrow,
  actions,
  children,
}: {
  active: NavKey;
  title: string;
  eyebrow?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const [role, setRole] = useState("");
  const [name, setName] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let mounted = true;
    fetch("/api/auth/me")
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        if (!mounted || !data?.user) return;
        setRole(data.user.role);
        setName(data.user.display_name || data.user.username);
      })
      .catch(() => {});
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [menuOpen]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.replace("/login");
  }

  const visibleNav = NAV.filter((item) => !item.roles || item.roles.includes(role));

  return (
    <div className="app-shell" dir="rtl">
      <aside id="app-navigation" className={`app-sidebar ${menuOpen ? "app-sidebar-open" : ""}`} aria-label="التنقل الرئيسي">
        <div className="app-brand">
          <div className="app-brand-mark" aria-hidden="true">أ</div>
          <div>
            <strong>أمانة</strong>
            <span>نظام الامتحانات</span>
          </div>
        </div>

        <nav className="app-nav">
          {visibleNav.map((item) => (
            <Link
              key={item.key}
              href={item.href}
              className={`app-nav-link ${active === item.key ? "app-nav-link-active" : ""}`}
              aria-current={active === item.key ? "page" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              <span className="app-nav-dot" aria-hidden="true" />
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="app-user">
          <div className="app-avatar" aria-hidden="true">{name.slice(0, 1) || "م"}</div>
          <div className="app-user-copy">
            <strong>{name || "المستخدم"}</strong>
            <span>{ROLE_NAMES[role] || "حساب نظامي"}</span>
          </div>
          <button className="app-icon-button" type="button" onClick={() => void logout()} aria-label="تسجيل الخروج">
            خروج
          </button>
        </div>
        <Link className="app-nav-link" href="/mobile/update" onClick={() => setMenuOpen(false)}>
          <span className="app-nav-dot" aria-hidden="true" />
          تحديث التطبيق
        </Link>
      </aside>

      <button
        className={`app-sidebar-backdrop ${menuOpen ? "app-sidebar-backdrop-open" : ""}`}
        type="button"
        aria-label="إغلاق القائمة"
        aria-hidden={!menuOpen}
        tabIndex={menuOpen ? 0 : -1}
        disabled={!menuOpen}
        onClick={() => {
          setMenuOpen(false);
          menuButtonRef.current?.focus();
        }}
      />

      <div className="app-workspace">
        <header className="app-topbar">
          <button ref={menuButtonRef} className="app-menu-button" type="button" aria-expanded={menuOpen} aria-controls="app-navigation" onClick={() => setMenuOpen((open) => !open)}>
            <span aria-hidden="true">☰</span>
            <span>القائمة</span>
          </button>
          <div className="app-heading">
            {eyebrow && <p>{eyebrow}</p>}
            <h1>{title}</h1>
          </div>
          {actions && <div className="app-actions">{actions}</div>}
        </header>
        <main className="app-content">{children}</main>
      </div>

      <nav className="app-mobile-nav" aria-label="التنقل السريع">
        {visibleNav.map((item) => (
          <Link key={item.key} href={item.href} className={active === item.key ? "app-mobile-nav-active" : ""}>
            <span className="app-mobile-nav-dot" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>
    </div>
  );
}
