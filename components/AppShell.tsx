"use client";

/**
 * The signed-in chrome: a sidebar on a desktop, a bottom bar on a phone.
 *
 * Both exist in the markup and CSS chooses — no viewport detection, no
 * hydration mismatch, no flash of the wrong navigation. The destinations are
 * the same either way; only the shape changes.
 *
 * WHY THIS REPLACED THE PHONE COLUMN. Every screen used to be 460px wide at any
 * viewport, which is right for a purchase and wasteful for a portfolio: a
 * holdings list has columns, and on a laptop there was a metre of empty space
 * beside it. The sidebar is the pattern that survives both mockups — the
 * dashboard's top tabs and the buy page's rail are the same four destinations,
 * and a rail scales past four where a row of tabs does not.
 */
import { usePathname } from "next/navigation";
import { AccountMenu } from "./AccountMenu";
import { SearchBox } from "./SearchBox";

interface Item {
  href: string;
  label: string;
  icon: (p: { active: boolean }) => React.JSX.Element;
}

const MAIN: Item[] = [
  { href: "/", label: "Home", icon: HomeIcon },
  { href: "/portfolio", label: "Portfolio", icon: ChartIcon },
  { href: "/buy", label: "Buy", icon: PlusIcon },
  { href: "/sell", label: "Sell", icon: MinusIcon },
  { href: "/orders", label: "Orders", icon: ListIcon },
];

/*
 * The phone bar keeps four. Five thumb targets across a 430px screen are too
 * narrow to hit reliably, and Sell is reachable from both the dashboard and
 * the portfolio -- which is where someone decides to sell anyway.
 */
const MOBILE: Item[] = MAIN.filter((i) => i.href !== "/sell");

const FOOTER: Item[] = [{ href: "/support", label: "How it works", icon: HelpIcon }];

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "/";
  const isActive = (href: string) =>
    href === "/" ? pathname === "/" : pathname.startsWith(href);

  return (
    <div className="min-h-dvh lg:flex">
      {/* ── Sidebar, desktop only ─────────────────────────────── */}
      <aside className="border-line bg-surface hidden w-60 shrink-0 flex-col border-r lg:flex">
        <div className="px-6 py-6">
          <a href="/" className="text-bright text-xl font-semibold tracking-tight">
            stocks<span className="text-accent">.me</span>
          </a>
        </div>

        <nav className="flex-1 px-3">
          {MAIN.map((item) => (
            <SidebarLink key={item.href} item={item} active={isActive(item.href)} />
          ))}
        </nav>

        <div className="border-line border-t px-3 py-4">
          {FOOTER.map((item) => (
            <SidebarLink key={item.href} item={item} active={isActive(item.href)} />
          ))}
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* ── Top bar ─────────────────────────────────────────── */}
        <header className="border-line flex items-center gap-3 px-5 py-4 lg:border-b lg:px-8">
          {/* The wordmark only appears here on a phone; the sidebar has it otherwise. */}
          <a href="/" className="text-bright text-lg font-semibold tracking-tight lg:hidden">
            stocks<span className="text-accent">.me</span>
          </a>
          <div className="ml-auto flex items-center gap-3 lg:ml-0 lg:w-full">
            <SearchBox />
            <AccountMenu />
          </div>
        </header>

        {/* Bottom padding clears the fixed phone nav. */}
        <main className="mx-auto w-full max-w-[1180px] flex-1 px-5 pb-28 lg:px-8 lg:pb-10">
          {children}
        </main>
      </div>

      <MobileNav pathname={pathname} isActive={isActive} />
    </div>
  );
}

function SidebarLink({ item, active }: { item: Item; active: boolean }) {
  const Icon = item.icon;
  return (
    <a
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={`relative mb-1 flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${
        active
          ? "bg-accent-dim/40 text-bright font-medium"
          : "text-muted hover:text-bright hover:bg-raised"
      }`}
    >
      {/* The active marker is a rule, not a filled block: it says "you are here"
          without competing with the content beside it. */}
      {active && <span className="bg-accent absolute top-2 bottom-2 -left-3 w-0.5 rounded-r" />}
      <Icon active={active} />
      {item.label}
    </a>
  );
}

function MobileNav({
  pathname,
  isActive,
}: {
  pathname: string;
  isActive: (href: string) => boolean;
}) {
  // An order page is a status link, often opened from outside the app. A nav
  // bar there implies an account the reader may not have.
  if (pathname.startsWith("/order/")) return null;

  return (
    <nav
      aria-label="Main"
      className="border-line bg-ink/90 fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur lg:hidden"
    >
      <div className="pb-safe mx-auto flex max-w-[460px] items-stretch px-2 pt-2">
        {MOBILE.map((item) => {
          const active = isActive(item.href);
          const Icon = item.icon;
          const primary = item.href === "/buy";
          return (
            <a
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex flex-1 flex-col items-center gap-1 rounded-xl py-1.5 text-[0.7rem] transition ${
                active ? "text-bright" : "text-muted"
              }`}
            >
              <span className={primary ? "bg-accent rounded-full p-1.5 text-white" : ""}>
                <Icon active={active} />
              </span>
              {item.label}
            </a>
          );
        })}
      </div>
    </nav>
  );
}

/* Icons inline: five shapes is less code than a dependency, and they can carry
   the active state directly. */
function HomeIcon({ active }: { active: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M3 8.5 10 3l7 5.5V16a1 1 0 0 1-1 1h-3.5v-5h-5v5H4a1 1 0 0 1-1-1V8.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill={active ? "currentColor" : "none"}
        fillOpacity={active ? 0.18 : 0}
      />
    </svg>
  );
}

function ChartIcon({ active }: { active: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M3 17h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      {[
        { x: 4.5, y: 9, h: 5 },
        { x: 9.5, y: 5, h: 9 },
        { x: 14.5, y: 11, h: 3 },
      ].map((b) => (
        <rect
          key={b.x}
          x={b.x}
          y={b.y}
          width="3"
          height={b.h}
          rx="1"
          stroke="currentColor"
          strokeWidth="1.5"
          fill={active ? "currentColor" : "none"}
          fillOpacity={active ? 0.22 : 0}
        />
      ))}
    </svg>
  );
}

function MinusIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M6.6 10h6.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10 6.6v6.8M6.6 10h6.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function ListIcon({ active }: { active: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect
        x="3.5"
        y="4"
        width="13"
        height="12"
        rx="2.5"
        stroke="currentColor"
        strokeWidth="1.5"
        fill={active ? "currentColor" : "none"}
        fillOpacity={active ? 0.18 : 0}
      />
      <path d="M6.5 8h7M6.5 11.5h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

function HelpIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <circle cx="10" cy="10" r="7.2" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7.9a2.1 2.1 0 1 1 2.6 2.1v1.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="10.1" cy="13.6" r="0.9" fill="currentColor" />
    </svg>
  );
}
