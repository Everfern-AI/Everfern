import { afterEach, expect, it, vi } from "vitest";
import { ComputerUseAgent } from "../computer-use";

vi.mock("../../../lib/ai-client", () => ({ AIClient: vi.fn() }));
vi.mock("../../runner/abort-manager", () => ({ globalAbortManager: { abortController: new AbortController(), streamAborted: false } }));
vi.mock("../desktop-overlay", () => ({ default: vi.fn() }));
vi.mock("../permission-checker", () => ({ checkToolPermission: vi.fn(), grantHandoff: vi.fn() }));

type Client = ConstructorParameters<typeof ComputerUseAgent>[0];
type Tool = ConstructorParameters<typeof ComputerUseAgent>[1];
const capture = () => vi.fn().mockResolvedValue({ screenshot: "data:image/png;base64,AA==" });
const agentFor = (screenshot: ReturnType<typeof capture>, chat: ReturnType<typeof vi.fn>) =>
  new ComputerUseAgent({ provider: "everfern", chat } as unknown as Client, { captureObservation: screenshot } as unknown as Tool, "everfern-tars-v1", "Open Music");

afterEach(() => vi.useRealTimers());

it("stops before calling the model when screen capture failed", async () => {
  const screenshot = capture().mockResolvedValue({ status: "error", detail: "Screen recording permission is missing." });
  const chat = vi.fn();
  await expect(agentFor(screenshot, chat).run()).rejects.toThrow("Screen recording permission is missing.");
  expect(chat).not.toHaveBeenCalled();
});

it("times out a stalled first model turn and cancels the provider request", async () => {
  vi.useFakeTimers();
  const chat = vi.fn(() => new Promise(() => {}));
  const status = vi.fn();
  const result = agentFor(capture(), chat).run(status);
  const rejected = expect(result).rejects.toThrow("The vision model did not respond in time");
  await vi.advanceTimersByTimeAsync(35_000);
  await rejected;
  const [request] = vi.mocked(chat as (...args: any[]) => unknown).mock.calls[0];
  expect(request.abortSignal.aborted).toBe(true);
  expect(status).toHaveBeenCalledWith("Waiting for the vision model · turn 1");
  expect(chat).toHaveBeenCalledTimes(1);
});
