import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { secureSession } from "../secure-session";
import { CLOUD_SESSION_KEY, useDesktopCloudSignIn } from "../use-desktop-cloud-sign-in";

afterEach(() => {
  secureSession.removeItem(CLOUD_SESSION_KEY);
  vi.unstubAllGlobals();
});

it("reports a resolved Electron launch failure and retries the same sign-in link", async () => {
  const openExternal = vi.fn()
    .mockResolvedValueOnce({ success: false })
    .mockResolvedValueOnce({ success: true });
  vi.stubGlobal("electronAPI", { system: { openExternal } });
  const { result } = renderHook(() => useDesktopCloudSignIn(vi.fn()));

  await act(async () => { await result.current.openBrowser(); });
  const failedLink = result.current.link;
  expect(result.current.error).toContain("Couldn't open your browser");
  expect(failedLink).toContain("desktop_code=");

  await act(async () => { await result.current.openBrowser(); });
  expect(openExternal.mock.calls).toEqual([[failedLink], [failedLink]]);
  expect(result.current.error).toBe("");
});

it("uses the native opener while Tauri's preload bridge is unavailable", async () => {
  const invoke = vi.fn().mockResolvedValue(undefined);
  const open = vi.fn();
  vi.stubGlobal("electronAPI", undefined);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.stubGlobal("open", open);
  const { result } = renderHook(() => useDesktopCloudSignIn(vi.fn()));

  await act(async () => { await result.current.openBrowser(); });
  expect(invoke).toHaveBeenCalledWith("ef_open_external", { url: result.current.link });
  expect(open).not.toHaveBeenCalled();
});

it("replaces the canceled attempt and ignores the old launch outcome", async () => {
  let failOpen!: (reason: Error) => void;
  const openExternal = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { failOpen = reject; }))
    .mockResolvedValueOnce(undefined);
  vi.stubGlobal("electronAPI", { system: { openExternal } });
  const { result } = renderHook(() => useDesktopCloudSignIn(vi.fn()));

  act(() => { void result.current.openBrowser(); });
  const firstLink = result.current.link;
  act(() => { result.current.cancel(); });
  await act(async () => { await result.current.openBrowser(); });
  await act(async () => { failOpen(new Error("Browser launch failed")); });

  expect(result.current.link).toBeTruthy();
  expect(result.current.link).not.toBe(firstLink);
  expect(result.current.error).toBe("");
});

it("polls the current attempt on the desktop callback and saves the session", async () => {
  const user = { id: "test-user" };
  const session = { accessToken: "test-access", refreshToken: "test-refresh", user };
  const fetchAuth = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ status: "complete", ...session }),
  });
  vi.stubGlobal("fetch", fetchAuth);
  let onProtocolLink!: () => Promise<void>;
  const unsubscribe = vi.fn();
  vi.stubGlobal("electronAPI", {
    system: { openExternal: vi.fn().mockResolvedValue(undefined) },
    on: vi.fn((_: string, handler: () => Promise<void>) => {
      onProtocolLink = handler;
      return unsubscribe;
    }),
  });
  const onComplete = vi.fn();
  const { result } = renderHook(() => useDesktopCloudSignIn(onComplete));
  await act(async () => { await result.current.openBrowser(); });
  const expectedCode = new URL(result.current.link!).searchParams.get("desktop_code");

  await act(async () => { await onProtocolLink(); });

  const [request] = fetchAuth.mock.calls[0];
  expect(new URL(request).searchParams.get("code")).toBe(expectedCode);
  expect(JSON.parse(secureSession.getItem(CLOUD_SESSION_KEY)!)).toEqual(session);
  expect(onComplete).toHaveBeenCalledWith(user);
  expect(unsubscribe).toHaveBeenCalledOnce();
});
