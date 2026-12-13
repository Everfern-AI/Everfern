import { describe, expect, it } from "vitest";
import { evaluateCell } from "../SheetsApp";

const run = (cells: Record<string, string>, ref: string) => evaluateCell(cells, ref, new Set());

describe("Sheets formula engine", () => {
  const cells: Record<string, string> = {
    F2: "500", F3: "3100", F4: "1500", F5: "2500", F6: "800",
    F7: "=SUM(F2:F6)",
    F8: "3000", F9: "820",
    F10: "=SUM(F8:F9)",
    F11: "=F7+F10",
  };

  it("sums a range", () => {
    expect(run(cells, "F7")).toBe(8400);
  });

  it("adds cells that are themselves range formulas", () => {
    expect(run(cells, "F11")).toBe(12220);
  });

  it("handles ranges mixed with single cells and other functions", () => {
    expect(run({ ...cells, A1: "=SUM(F2:F3, F4) + MAX(F5:F6)" }, "A1")).toBe(7600);
    expect(run({ ...cells, A1: "=AVERAGE(F2:F3)" }, "A1")).toBe(1800);
    expect(run({ ...cells, A1: '=IF(F7>8000,"over","under")' }, "A1")).toBe("over");
  });

  it("still reports a cycle", () => {
    expect(run({ A1: "=A2", A2: "=A1" }, "A1")).toBe("#CYCLE");
  });
});
