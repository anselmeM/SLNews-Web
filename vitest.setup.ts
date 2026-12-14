import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { vi, afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: null, status: "unauthenticated" }),
  signOut: vi.fn(),
  signIn: vi.fn(),
}));

vi.mock("next-auth", () => ({
  default: vi.fn(),
  auth: vi.fn(() => Promise.resolve(null)),
  handlers: { GET: vi.fn(), POST: vi.fn() },
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/app/actions/user-actions", () => ({
  toggleSavedArticle: vi.fn(),
  getSavedArticleIds: vi.fn(() => Promise.resolve([])),
  getFeedInterestCategories: vi.fn(() => Promise.resolve([])),
  loadPreferences: vi.fn(() =>
    Promise.resolve({ preferredTopics: [] })
  ),
  savePreferences: vi.fn(),
  updateProfile: vi.fn(() => Promise.resolve({ success: true })),
}));

vi.mock("next/link", async () => {
  const React = await import("react");
  const Link = React.forwardRef<HTMLAnchorElement, { children: React.ReactNode; href: string; className?: string }>(
    function MockLink({ children, href, className }, ref) {
      return React.createElement("a", { href, className, ref }, children);
    }
  );
  return { default: Link };
});

vi.mock("next/image", async () => {
  const React = await import("react");
  const Image = React.forwardRef<HTMLImageElement, { src: string; alt: string; fill?: boolean; priority?: boolean; sizes?: string; className?: string; [key: string]: unknown }>(
    function MockImage(props, ref) {
      return React.createElement("img", { ...props, ref });
    }
  );
  return { default: Image };
});

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("framer-motion", async () => {
  const React = await import("react");
  const createTag = (tag: string) => {
    const Component = ({
      children,
      ...props
    }: { children?: React.ReactNode;[key: string]: unknown }) => {
      const rest = Object.fromEntries(
        Object.entries(props).filter(([key]) => ![
          "whileHover",
          "whileTap",
          "initial",
          "animate",
          "exit",
          "transition",
          "variants",
          "drag",
          "dragConstraints",
          "dragElastic",
          "onDragStart",
          "onDragEnd",
        ].includes(key))
      );
      return React.createElement(tag, rest, children);
    };
    Component.displayName = `mock-${tag}`;
    return Component;
  };
  return {
    motion: {
      article: createTag("article"),
      div: createTag("div"),
    },
    m: {
      article: createTag("article"),
      div: createTag("div"),
      button: createTag("button"),
      aside: createTag("aside"),
    },
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => children,
    domMax: {},
    useMotionValue: (initial: number) => ({ get: () => initial }),
    useTransform: () => 1,
  };
});
