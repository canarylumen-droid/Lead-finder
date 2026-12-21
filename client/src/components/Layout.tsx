import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import type { User } from "../App";
import {
  LayoutDashboard, Settings, Mail, Server, Globe,
  LogOut, Menu, X, Zap, BarChart2, PanelLeftClose, PanelLeftOpen,
} from "lucide-react";

interface NavItem {
  label: string;
  path:  string;
  Icon:  React.ComponentType<{ size?: number | string; className?: string }>;
}

const NAV: NavItem[] = [
  { label: "Dashboard",      path: "/",           Icon: LayoutDashboard },
  { label: "New Scrape",     path: "/setup",      Icon: Settings },
  { label: "SMTP Providers", path: "/smtp",       Icon: Mail },
  { label: "Mailcow",        path: "/mailcow",    Icon: Server },
  { label: "DNS Manager",    path: "/dns",        Icon: Globe },
  { label: "Analytics",      path: "/analytics",  Icon: BarChart2 },
];

function NavLinks({ current, onClick, collapsed = false }: { current: string; onClick?: () => void; collapsed?: boolean }) {
  return (
    <nav className={`flex flex-col gap-1 ${collapsed ? "px-2" : "px-3"}`}>
      {NAV.map(({ label, path, Icon }) => {
        const active = path === "/" ? current === "/" : current.startsWith(path);
        return (
          <Link key={path} href={path} onClick={onClick}>
            <span
              data-testid={`nav-${label.toLowerCase().replace(/\s+/g, "-")}`}
              title={collapsed ? label : undefined}
              className={`flex items-center ${collapsed ? "justify-center px-0" : "gap-3 px-3"} py-2.5 rounded-lg text-sm font-medium cursor-pointer transition-colors select-none ${
                active
                  ? "bg-[hsl(var(--primary)/0.15)] text-[hsl(var(--primary))] border border-[hsl(var(--primary)/0.3)]"
                  : "text-[hsl(var(--muted-foreground))] hover:bg-[hsl(var(--muted))] hover:text-[hsl(var(--foreground))] border border-transparent"
              }`}
            >
              <Icon size={16} />
              {!collapsed && <span className="truncate">{label}</span>}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}

function SidebarInner({ current, user, onLogout, onClose, collapsed = false, onToggleCollapse }: {
  current: string; user: User; onLogout: () => void; onClose?: () => void; collapsed?: boolean; onToggleCollapse?: () => void;
}) {
  return (
    <div className="flex flex-col h-full">
      <div className={`flex items-center ${collapsed ? "justify-center px-2" : "justify-between px-4"} py-4 border-b border-[hsl(var(--border))] gap-2`}>
        <div className={`flex items-center ${collapsed ? "justify-center" : "gap-2.5"} min-w-0`}>
          <div className="w-8 h-8 rounded-lg bg-[hsl(var(--primary))] flex items-center justify-center shrink-0">
            <Zap size={15} className="text-black" />
          </div>
          {!collapsed && <span className="font-bold text-[hsl(var(--foreground))] truncate">Lead Finder</span>}
        </div>
        {!collapsed && onToggleCollapse && (
          <button onClick={onToggleCollapse} className="hidden md:inline-flex p-1.5 rounded-md text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]" title="Collapse sidebar">
            <PanelLeftClose size={16} />
          </button>
        )}
      </div>

      {collapsed && onToggleCollapse && (
        <div className="hidden md:flex justify-center px-2 pt-3">
          <button onClick={onToggleCollapse} className="p-2 rounded-md text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] hover:bg-[hsl(var(--muted))]" title="Expand sidebar">
            <PanelLeftOpen size={16} />
          </button>
        </div>
      )}

      <div className="flex-1 py-4 overflow-y-auto">
        <NavLinks current={current} onClick={onClose} collapsed={collapsed} />
      </div>

      <div className={`${collapsed ? "px-2" : "px-4"} py-4 border-t border-[hsl(var(--border))]`}>
        {!collapsed && <p className="text-xs text-[hsl(var(--muted-foreground))] mb-3 truncate" title={user.email}>{user.email}</p>}
        <button
          onClick={onLogout}
          data-testid="button-logout"
          title="Sign out"
          className={`flex items-center ${collapsed ? "justify-center w-full" : "gap-2"} text-sm text-[hsl(var(--muted-foreground))] hover:text-red-400 transition-colors`}
        >
          <LogOut size={15} />
          {!collapsed && "Sign out"}
        </button>
      </div>
    </div>
  );
}

export default function Layout({ user, onLogout, children }: {
  user: User; onLogout: () => void; children: React.ReactNode;
}) {
  const [location] = useLocation();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem("lf_sidebar_collapsed") === "1"; } catch { return false; }
  });

  useEffect(() => {
    try { localStorage.setItem("lf_sidebar_collapsed", collapsed ? "1" : "0"); } catch {}
  }, [collapsed]);

  return (
    <div className="flex h-screen overflow-hidden bg-[hsl(var(--background))]">
      {/* Desktop sidebar */}
      <aside className={`hidden md:flex ${collapsed ? "w-[72px]" : "w-64"} shrink-0 flex-col border-r border-[hsl(var(--border))] bg-[hsl(var(--card))] transition-all duration-200`}>
        <SidebarInner current={location} user={user} onLogout={onLogout} collapsed={collapsed} onToggleCollapse={() => setCollapsed(v => !v)} />
      </aside>

      {/* Mobile */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden overflow-x-hidden">
        {/* Top bar */}
        <header className="md:hidden flex items-center justify-between px-4 py-3 border-b border-[hsl(var(--border))] bg-[hsl(var(--card))] shrink-0 z-30">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded bg-[hsl(var(--primary))] flex items-center justify-center shrink-0">
              <Zap size={13} className="text-black" />
            </div>
            <span className="font-bold text-sm text-[hsl(var(--foreground))] truncate">Lead Finder</span>
          </div>
          <button
            onClick={() => setOpen(!open)}
            data-testid="button-hamburger"
            className="p-2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))] transition-colors"
          >
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
        </header>

        {/* Mobile drawer overlay */}
        {open && (
          <div
            className="md:hidden fixed inset-0 z-40 bg-black/60"
            onClick={() => setOpen(false)}
          />
        )}
        <div
          className={`md:hidden fixed top-0 left-0 h-full w-72 max-w-[85vw] z-50 bg-[hsl(var(--card))] border-r border-[hsl(var(--border))] transform transition-transform duration-200 ${
            open ? "translate-x-0" : "-translate-x-full"
          }`}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b border-[hsl(var(--border))]">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded bg-[hsl(var(--primary))] flex items-center justify-center">
                <Zap size={13} className="text-black" />
              </div>
              <span className="font-bold text-sm text-[hsl(var(--foreground))]">Lead Finder</span>
            </div>
            <button onClick={() => setOpen(false)} className="p-2 text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]"><X size={18} /></button>
          </div>
          <SidebarInner current={location} user={user} onLogout={onLogout} onClose={() => setOpen(false)} />
        </div>

        <main className="flex-1 overflow-y-auto min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}
