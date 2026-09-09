// Structural variation only. No model selector or expected-answer implementation.
export function* needles() {
  let id = 0;
  for (const rowAt of [0, 15, 30])
    for (const cellAt of [0, 1, 2])
      for (const date of [null, "2026-01-02", "2026-08-20", "2026-09-08", "2026-09-09"])
        for (const headers of [
          ["Task", "Practice", "Notes"],
          ["1", "2", "3"],
        ])
          for (const whitespace of [false, true])
            for (const mixed of [false, true])
              for (const authority of ["CURRENT", "HISTORICAL", "REOPENED"]) {
                const needle = `${mixed ? "fINish" : "Finish"} independent evidence ${id++}${date === "2026-09-09" ? " due today" : date === "2026-09-08" ? " overdue" : ""}`;
                const source_context = Array.from({ length: 31 }, (_, r) => {
                  const cells = headers.map((header, c) => ({
                    index: c,
                    header,
                    text:
                      r === rowAt && c === cellAt
                        ? mixed
                          ? `Completed review; ${needle}; Completed review`
                          : needle
                        : `Background observation ${r}/${c}`,
                  }));
                  if (whitespace) for (const cell of cells) cell.text = `  ${cell.text}  `;
                  return {
                    source_ref: `row:${r}`,
                    source_id: "teacher",
                    section_id: "stats",
                    date,
                    text: cells.map((c) => c.text).join(" | "),
                    structure: { kind: "TABLE_ROW", cells },
                    source_authority: authority === "CURRENT" ? "CURRENT" : "HISTORICAL",
                  };
                });
                yield {
                  id: `needle:${id}`,
                  needle,
                  authority,
                  input: {
                    target: {
                      today: "2026-09-09",
                      requested_range: { from: "2026-09-09", to: "2026-09-09" },
                    },
                    source_context,
                  },
                  expected: { must_preserve: [needle], source_ref: `row:${rowAt}` },
                };
              }
}
