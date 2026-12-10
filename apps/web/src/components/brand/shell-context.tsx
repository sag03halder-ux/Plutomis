import { createContext, useContext } from "react";

/**
 * True below ProtectedLayout (the app shell: sidebar, header). There, waiting for data must not cover the shell
 * with a full-screen loader, so PageLoader draws skeletons. Outside it (sign in, public pages, the auth check)
 * there is no shell to keep, so the full-screen BootLoader is right.
 */
const ShellContext = createContext(false);

export const ShellProvider = ShellContext.Provider;

export function useInShell(): boolean {
  return useContext(ShellContext);
}
