import { useSyncExternalStore } from "react";
import { browserAuthTransport } from "./client.ts";
import { AuthController } from "./state.ts";
import { sessionFetch } from "./sessionFetch.ts";

const sessionChannel = typeof window !== "undefined" && typeof BroadcastChannel !== "undefined"
  ? new BroadcastChannel("budograph-session") : null;
export const auth = new AuthController({
  ...browserAuthTransport,
  async signIn(email, password) {
    await browserAuthTransport.signIn(email, password);
    sessionChannel?.postMessage("changed");
  },
  async signOut() {
    await browserAuthTransport.signOut();
    sessionChannel?.postMessage("changed");
  },
});
if (sessionChannel) sessionChannel.onmessage = (event) => {
  if (event.data === "changed") void auth.sessionChanged();
};
if (typeof window !== "undefined")
  window.fetch = sessionFetch(auth, window.fetch.bind(window), window.location.origin);
export function useAuth() {
  return useSyncExternalStore(auth.subscribe, auth.getSnapshot);
}
