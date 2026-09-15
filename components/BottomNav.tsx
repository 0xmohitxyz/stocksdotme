"use client";

/**
 * The bottom bar. Four destinations, thumb-height.
 *
 * Fixed to the bottom because this is shaped like a phone app and the reach of
 * a thumb is the constraint that matters. Four is the limit: a fifth makes each
 * target too narrow to hit and turns navigation into a decision.
 *
 * Buy is centre-weighted rather than a floating circle. A floating action
 * button would cover content on short screens and is the one place the
 * reference app's layout does not survive having a scrolling list behind it.
 */
import { usePathname } from "next/navigation";
import { useWallet } from "./WalletContext";

interface NavItem {
  href: string;
  label: string;
  icon: (props: { active: boolean }) => React.JSX.Element;
  /** The one action, rendered filled. Exactly one item should set this. */
  primary?: boolean;
}

const ITEMS: NavItem[] = [
  { href: "/", label: "Home", icon: HomeIcon },
  { href: "/portfolio", label: "Portfolio", icon: ChartIcon },
  { href: "/buy", label: "Buy", icon: PlusIcon, primary: true },
  { href: "/orders", label: "Orders", icon: ListIcon },
];

export function BottomNav() {
  const pathname = usePathname() ?? "/";
  const { authenticated } = useWallet();
  // Hidden until there is an account — an empty app has nowhere to navigate to.
  if (!authenticated) return null;
  return <Bar pathname={pathname} />;
}

function Bar({ pathname }: { pathname: string }) {
  // The order page is a status link, often opened from outside the app. A nav
  // bar there implies an account the reader may not have.
  if (pathname.startsWith("/order/")) return null;

  return (
    <nav
      aria-label="Main"
      className="border-line bg-ink/90 fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur"
    >
      <div className="mx-auto flex max-w-[460px] items-stretch px-2 pt-2 pb-safe">
        {ITEMS.map((item) => {
          const active =
            item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
          const Icon = item.icon;
          return (
            <a
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={`flex flex-1 flex-col items-center gap-1 rounded-xl py-1.5 text-[0.7rem] transition ${
                active ? "text-bright" : "text-muted hover:text-body"
              }`}
            >
              <span className={item.primary ? "bg-accent rounded-full p-1.5 text-white" : ""}>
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

/*
 * Icons inline rather than from a set: four shapes is less code than a
 * dependency, and they can carry the active state directly.
 */
function HomeIcon({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M3 8.5 10 3l7 5.5V16a1 1 0 0 1-1 1h-3.5v-5h-5v5H4a1 1 0 0 1-1-1V8.5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        fill={active ? "currentColor" : "none"}
        fillOpacity={active ? 0.15 : 0}
      />
    </svg>
  );
}

function ChartIcon({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M3 17h14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <rect
        x="4.5" y="9" width="3" height="5" rx="1"
        stroke="currentColor" strokeWidth="1.5"
        fill={active ? "currentColor" : "none"} fillOpacity={active ? 0.2 : 0}
      />
      <rect
        x="9.5" y="5" width="3" height="9" rx="1"
        stroke="currentColor" strokeWidth="1.5"
        fill={active ? "currentColor" : "none"} fillOpacity={active ? 0.2 : 0}
      />
      <rect
        x="14.5" y="11" width="3" height="3" rx="1"
        stroke="currentColor" strokeWidth="1.5"
        fill={active ? "currentColor" : "none"} fillOpacity={active ? 0.2 : 0}
      />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function ListIcon({ active }: { active: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden>
      <rect
        x="3.5" y="4" width="13" height="12" rx="2.5"
        stroke="currentColor" strokeWidth="1.5"
        fill={active ? "currentColor" : "none"} fillOpacity={active ? 0.15 : 0}
      />
      <path d="M6.5 8h7M6.5 11.5h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
