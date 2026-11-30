import { Component, Suspense, lazy, type ComponentType, type ReactNode } from "react";

const RELOADED = "kwamaiko:reloaded-for-new-version";

function note(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * A page whose code is fetched only when someone opens it. A customer on the
 * shop never downloads the kitchen, rider or manager screens.
 *
 * Each release gives the page files new names. A tab left open across a
 * release still asks for the old names and gets nothing; the fix is the new
 * index page, so the tab reloads itself once. If the file still cannot be
 * fetched (no connection), PageBoundary says so.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      const page = await load();
      note()?.removeItem(RELOADED);
      return page;
    } catch (e) {
      const store = note();
      if (store && !store.getItem(RELOADED)) {
        store.setItem(RELOADED, "1");
        window.location.reload();
        // The reload takes over: keep showing "Loading…" until it does.
        return new Promise<{ default: T }>(() => undefined);
      }
      throw e;
    }
  });
}

function PageLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-white">
      <p className="text-xs font-bold uppercase tracking-widest text-neutral-400">Loading…</p>
    </div>
  );
}

/** Shows "Loading…" while a page's code arrives, and a way out when it cannot. */
export class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-white px-4 text-center">
          <h1 className="mb-2 text-xl font-light tracking-tighter text-neutral-900">This page could not be loaded</h1>
          <p role="alert" className="mb-5 max-w-sm text-sm text-neutral-600">
            Check your connection and try again.
          </p>
          <button
            type="button"
            onClick={() => {
              note()?.removeItem(RELOADED);
              window.location.reload();
            }}
            className="cursor-pointer bg-[#ffe500] px-8 py-3 text-xs font-bold uppercase tracking-wider text-neutral-900 transition-all hover:bg-neutral-900 hover:text-white"
          >
            Try again
          </button>
        </div>
      );
    }
    return <Suspense fallback={<PageLoading />}>{this.props.children}</Suspense>;
  }
}
