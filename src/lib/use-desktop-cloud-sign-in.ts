"use client";

import { useEffect, useRef, useState } from "react";
import { API_URL, LANDING_URL } from "./cloud-vms";
import { secureSession } from "./secure-session";

export const CLOUD_SESSION_KEY = "everfern_cloud_session";

async function openSignInPage(url: string) {
  const system = window.electronAPI?.system;
  if (system?.openExternal) {
    // Electron resolves with a result object. Tauri resolves without a value and rejects on failure.
    const result = await system.openExternal(url);
    if (result?.success === false) {
      throw new Error("The browser could not be opened");
    }
    return;
  }

  // In Tauri, the renderer bridge can redirect window.open to an embedded window.
  const native = (window as Window & { __TAURI__?: { core?: { invoke: (command: string, args: { url: string }) => Promise<unknown> } } }).__TAURI__?.core;
  if (native) {
    await native.invoke("ef_open_external", { url });
    return;
  }

  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new Error("The browser blocked the sign-in tab");
  tab.opener = null;
  tab.location.replace(url);
}

export function useDesktopCloudSignIn<User>(onComplete: (user: User) => void) {
  const [attempt, setAttempt] = useState<{ code: string; url: string } | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "manual">("idle");
  const currentCode = useRef<string | null>(null);
  const openingCode = useRef<string | null>(null);

  useEffect(() => {
    if (!attempt) return;
    const controller = new AbortController();
    const api = window.electronAPI;
    let polling = false;
    const poll = async () => {
      if (polling || currentCode.current !== attempt.code) return;
      polling = true;
      try {
        const url = new URL(`${API_URL.replace(/\/$/, "")}/api/auth/desktop-poll`);
        url.searchParams.set("code", attempt.code);
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok || response.status === 202) return;
        const { status, accessToken, refreshToken, user } = await response.json();
        if (status !== "complete" || controller.signal.aborted || currentCode.current !== attempt.code) return;
        secureSession.setItem(CLOUD_SESSION_KEY, JSON.stringify({ accessToken, refreshToken, user }));
        currentCode.current = null;
        setAttempt(null);
        setOpening(false);
        onComplete(user);
      } catch {
        // Temporary connection errors can resolve on the next poll.
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(poll, 2500);
    const unsubscribe = api?.on?.("acp:protocol-link", poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      unsubscribe?.();
    };
  }, [attempt, onComplete]);

  async function openBrowser() {
    if (openingCode.current && openingCode.current === currentCode.current) return;
    setError("");
    let pending = attempt;
    if (!pending) {
      const code = crypto.randomUUID();
      const url = new URL(`${LANDING_URL.replace(/\/$/, "")}/login`);
      url.searchParams.set("source", "desktop");
      url.searchParams.set("desktop_code", code);
      pending = { code, url: url.href };
      currentCode.current = code;
      setAttempt(pending);
    }
    openingCode.current = pending.code;
    setOpening(true);
    try {
      await openSignInPage(pending.url);
    } catch {
      if (currentCode.current === pending.code) setError("Couldn't open your browser. Try again or copy the sign-in link.");
    } finally {
      if (openingCode.current === pending.code) openingCode.current = null;
      if (currentCode.current === pending.code) setOpening(false);
    }
  }

  async function copyLink() {
    if (!attempt) return;
    let status: "copied" | "manual";
    try {
      await navigator.clipboard.writeText(attempt.url);
      status = "copied";
    } catch {
      status = "manual";
    }
    if (currentCode.current === attempt.code) setCopyStatus(status);
  }

  function cancel() {
    currentCode.current = null;
    setAttempt(null);
    setOpening(false);
    setError("");
    setCopyStatus("idle");
  }

  return { link: attempt?.url, opening, error, copyStatus, openBrowser, copyLink, cancel };
}
