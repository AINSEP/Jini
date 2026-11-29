import { describe, expect, it } from "vitest";

import { createHttpFormsApi, type FormsTransportPort } from "../adapters/http.js";
import { formAnswerColumns, formAnswerFile, formatFormAnswer, formSubmissionRows } from "../html-rules.js";
import type { AdminFormSubmission } from "../models.js";
import { submissionView } from "../models.js";
import type { AdminFormSubmission as PortSubmission } from "../../core/ports/forms.js";

/**
 * @file Submission answers as display text, and the file-answer download URL (2026-10-11).
 * Multi-choice answers are stored as arrays and file answers as `{ mediaId, filename, ... }`; the
 * submissions table and detail view showed them through `String()` as `a,b` and `[object Object]`.
 */

const file = { mediaId: "m 1", filename: "moodboard.png", contentType: "image/png", byteSize: 157 };
const options = [
  { value: "current-event", label: "Current event" },
  { value: "corporate", label: "Corporate events" },
];

it("preserves typed number, choice-array and file answers across the admin boundary", () => {
  const source: PortSubmission = {
    id: "s-rich", formDefinitionId: "f1", sourceIp: "127.0.0.1", submittedAt: "2026-11-05T00:00:00.000Z",
    data: { count: 7, choices: ["corporate", "current-event"], upload: file },
  };
  const row: AdminFormSubmission = submissionView({ submission: source });
  const columns = formAnswerColumns({ fields: [
    { id: "count", label: "Count", type: "number", required: false },
    { id: "choices", label: "Choices", type: "multi-select", required: false, options },
    { id: "upload", label: "Upload", type: "file", required: false },
  ] });
  expect(columns.map(column => column.cell(row))).toEqual(["7", "Corporate events, Current event", "moodboard.png (157 B)"]);
  expect(formSubmissionRows({ data: row.data, answerColumns: columns }).map(item => item.value)).toEqual(["7", "Corporate events, Current event", "moodboard.png (157 B)"]);
  expect(row.data).toEqual(source.data);
  expect(row.data).not.toBe(source.data);
});

function submission(data: Record<string, unknown>): AdminFormSubmission {
  return { id: "s1", formDefinitionId: "f1", data: data as AdminFormSubmission["data"], sourceIp: "127.0.0.1", submittedAt: "2026-10-11T00:00:00.000Z" } as unknown as AdminFormSubmission;
}

function fakeTransport(): FormsTransportPort {
  return {
    request: async () => { throw new Error("no request expected"); },
    url: ({ path }) => `https://host/api${path}`,
  };
}

describe("formatFormAnswer", () => {
  it("resolves stored choice values to their option labels", () => {
    expect(formatFormAnswer({ value: "current-event", options })).toBe("Current event");
    expect(formatFormAnswer({ value: "corporate", options })).toBe("Corporate events");
  });

  it("joins multi-choice labels in submitted order with a comma and space", () => {
    expect(formatFormAnswer({ value: ["corporate", "current-event"], options })).toBe("Corporate events, Current event");
  });

  it("keeps unknown values alongside known labels when options have been removed", () => {
    expect(formatFormAnswer({ value: "removed-option", options })).toBe("removed-option");
    expect(formatFormAnswer({ value: ["current-event", "removed-option", "corporate"], options })).toBe("Current event, removed-option, Corporate events");
    expect(formatFormAnswer({ value: "current-event", options: [] })).toBe("current-event");
  });

  it("joins multi-choice arrays with a comma and space", () => {
    expect(formatFormAnswer({ value: ["day-of", "vendors"] })).toBe("day-of, vendors");
  });

  it("shows a file answer as its filename and size", () => {
    expect(formatFormAnswer({ value: file })).toBe("moodboard.png (157 B)");
    expect(formatFormAnswer({ value: { ...file, byteSize: 2048 } })).toBe("moodboard.png (2 KB)");
    expect(formatFormAnswer({ value: { ...file, byteSize: 3 * 1024 * 1024 } })).toBe("moodboard.png (3 MB)");
    expect(formatFormAnswer({ value: { mediaId: "m", filename: "a.pdf" } })).toBe("a.pdf");
  });

  it("keeps scalars as before and never prints [object Object]", () => {
    expect(formatFormAnswer({ value: true })).toBe("Yes");
    expect(formatFormAnswer({ value: false })).toBe("No");
    expect(formatFormAnswer({ value: 120 })).toBe("120");
    expect(formatFormAnswer({ value: "Jordan" })).toBe("Jordan");
    expect(formatFormAnswer({ value: undefined })).toBe("");
    expect(formatFormAnswer({ value: null })).toBe("");
    expect(formatFormAnswer({ value: { other: 1 } })).toBe('{"other":1}');
  });
});

describe("formatFormAnswer booleans and dates", () => {
  const en = { locale: "en-US" };

  it("shows booleans with the host's translated labels", () => {
    expect(formatFormAnswer({ value: true, type: "toggle" }, { yes: "Oui", no: "Non" })).toBe("Oui");
    expect(formatFormAnswer({ value: false, type: "checkbox" }, { yes: "Oui", no: "Non" })).toBe("Non");
  });

  it("shows date, time and datetime answers as entered, in the locale's short form", () => {
    expect(formatFormAnswer({ value: "2026-11-02", type: "date" }, en)).toBe("Nov 2, 2026");
    expect(formatFormAnswer({ value: "10:15", type: "time" }, en)).toBe("10:15 AM");
    expect(formatFormAnswer({ value: "2026-11-02T10:15", type: "datetime" }, en)).toBe("Nov 2, 2026, 10:15 AM");
    expect(formatFormAnswer({ value: "2026-11-02T23:45:30", type: "datetime" }, en)).toBe("Nov 2, 2026, 11:45 PM");
    expect(formatFormAnswer({ value: "2026-11-02", type: "date" }, { locale: "en-GB" })).toBe("2 Nov 2026");
  });

  it("keeps unparseable temporal answers and date-shaped text in other fields raw", () => {
    expect(formatFormAnswer({ value: "soon", type: "date" }, en)).toBe("soon");
    expect(formatFormAnswer({ value: "", type: "datetime" }, en)).toBe("");
    expect(formatFormAnswer({ value: "2026-11-02T10:15", type: "text" }, en)).toBe("2026-11-02T10:15");
    expect(formatFormAnswer({ value: "2026-11-02" }, en)).toBe("2026-11-02");
  });

  it("formats table cells and detail rows by field type without changing stored answers", () => {
    const columns = formAnswerColumns({ fields: [
      { id: "consent", label: "Consent", type: "toggle", required: false },
      { id: "when", label: "When", type: "datetime", required: false },
    ] as never }, { ...en, yes: "Sí", no: "No" });
    const row = submission({ consent: true, when: "2026-11-02T10:15" });
    expect(columns.map(column => column.cell(row))).toEqual(["Sí", "Nov 2, 2026, 10:15 AM"]);
    expect(formSubmissionRows({ data: row.data, answerColumns: columns }).map(r => r.value)).toEqual(["Sí", "Nov 2, 2026, 10:15 AM"]);
    expect(row.data).toEqual({ consent: true, when: "2026-11-02T10:15" });
  });
});

describe("formAnswerFile", () => {
  it("narrows only objects carrying a string mediaId and filename", () => {
    expect(formAnswerFile({ value: file })).toEqual({ mediaId: "m 1", filename: "moodboard.png", byteSize: 157 });
    expect(formAnswerFile({ value: { mediaId: "m" } })).toBeNull();
    expect(formAnswerFile({ value: ["m"] })).toBeNull();
    expect(formAnswerFile({ value: "m" })).toBeNull();
    expect(formAnswerFile({ value: null })).toBeNull();
  });
});

describe("submission table and detail rows", () => {
  it.each([
    { type: "select", value: "current-event", expected: "Current event" },
    { type: "radio", value: "corporate", expected: "Corporate events" },
    { type: "checkbox-group", value: ["corporate", "removed-option", "current-event"], expected: "Corporate events, removed-option, Current event" },
    { type: "multi-select", value: ["current-event", "corporate"], expected: "Current event, Corporate events" },
  ])("uses the $type field's options in table cells without changing stored answers", ({ type, value, expected }) => {
    const answerColumns = formAnswerColumns({ fields: [{ id: "services", label: "Services", type, required: false, options }] });
    const row = submission({ services: Array.isArray(value) ? [...value] : value });
    expect(answerColumns[0]!.cell(row)).toBe(expected);
    expect(row.data.services).toEqual(value);
  });

  const columns = formAnswerColumns({ fields: [
    { id: "services", label: "Services", type: "multi-select", required: false },
    { id: "inspiration", label: "Inspiration", type: "file", required: false },
  ] as never });

  it("formats table cells through formatFormAnswer", () => {
    const row = submission({ services: ["a", "b"], inspiration: file });
    expect(columns.map(column => column.cell(row))).toEqual(["a, b", "moodboard.png (157 B)"]);
  });

  it("gives detail rows the file reference for the download link", () => {
    const rows = formSubmissionRows({ data: { services: ["a"], inspiration: file } as never, answerColumns: columns });
    expect(rows).toEqual([
      { key: "services", label: "Services", value: "a", file: null },
      { key: "inspiration", label: "Inspiration", value: "moodboard.png (157 B)", file: { mediaId: "m 1", filename: "moodboard.png", byteSize: 157 } },
    ]);
  });
});

describe("createHttpFormsApi submissionFileUrl", () => {
  it("builds the media original URL under the host's media path", () => {
    const api = createHttpFormsApi({ transport: fakeTransport(), basePath: "/workspaces/w/forms" }, { mediaBasePath: "/workspaces/w/media/" });
    expect(api.submissionFileUrl?.({ mediaId: "m 1" })).toBe("https://host/api/workspaces/w/media/m%201/original");
  });

  it("is absent when the host wires no media path", () => {
    const api = createHttpFormsApi({ transport: fakeTransport(), basePath: "/workspaces/w/forms" });
    expect(api.submissionFileUrl).toBeUndefined();
  });
});

describe("formSubmissionRows fallbacks", () => {
  it("labels an answer whose field was removed with the fallback, formatting it plainly", () => {
    expect(formSubmissionRows({ data: { gone: true }, answerColumns: [] }, { unknownFieldLabel: "Removed" })).toEqual([
      { key: "gone", label: "Removed", value: "Yes", file: null },
    ]);
  });

  it("uses the default fallback label for a blank header, and formats plainly when a column has no formatter", () => {
    const column = { key: "answer:blank", header: "  ", cell: () => "" };
    expect(formSubmissionRows({ data: { blank: "x" }, answerColumns: [column] })).toEqual([
      { key: "blank", label: "Unknown field", value: "x", file: null },
    ]);
  });
});

describe("formatFormAnswer scalars", () => {
  it("shows a file answer without a size as its filename alone", () => {
    expect(formatFormAnswer({ value: { mediaId: "m", filename: "a.pdf" } })).toBe("a.pdf");
  });

  it("shows file sizes in KB and MB", () => {
    expect(formatFormAnswer({ value: { mediaId: "m", filename: "a", byteSize: 2048 } })).toBe("a (2 KB)");
    expect(formatFormAnswer({ value: { mediaId: "m", filename: "a", byteSize: 1572864 } })).toBe("a (1.5 MB)");
  });

  it("shows a number as its digits and any other object as JSON", () => {
    expect(formatFormAnswer({ value: 7 })).toBe("7");
    expect(formatFormAnswer({ value: { a: 1 } })).toBe('{"a":1}');
  });

  it("treats a value equal to a temporal type name only by its field type", () => {
    expect(formatFormAnswer({ value: "date", type: "text" })).toBe("date");
  });
});

describe('captured historical evidence',()=>{
  it('detail labels and option meanings stay original after current descriptors change',()=>{
    const evidence={version:1 as const,fields:[{id:'choice',label:'Original question',type:'select' as const,required:false,options:[{value:'a',label:'Original answer'}]}],consent:[],schemaHash:'a'.repeat(64),capturedAt:'now',source:'native' as const};
    const answerColumns=formAnswerColumns({fields:[{id:'choice',label:'Changed question',type:'select',required:false,options:[{value:'a',label:'Changed meaning'}]}]});
    expect(formSubmissionRows({data:{choice:'a'},answerColumns,evidence})).toEqual([{key:'choice',label:'Original question',value:'Original answer',file:null}]);
  });

  it('table cells read captured option meanings, and fall back to current descriptors for an uncaptured field', () => {
    const evidence = { version: 1 as const, fields: [{ id: 'choice', label: 'Original question', type: 'select' as const, required: false, options: [{ value: 'a', label: 'Original answer' }] }], consent: [], schemaHash: 'a'.repeat(64), capturedAt: 'now', source: 'native' as const };
    const [choice, added] = formAnswerColumns({ fields: [
      { id: 'choice', label: 'Changed question', type: 'select', required: false, options: [{ value: 'a', label: 'Changed meaning' }] },
      { id: 'added', label: 'Added later', type: 'select', required: false, options: [{ value: 'b', label: 'Current label' }] },
    ] });
    const row: AdminFormSubmission = { ...submission({ choice: 'a', added: 'b' }), evidence };
    expect([choice!.cell(row), added!.cell(row)]).toEqual(['Original answer', 'Current label']);
  });
});

it("does not interpret a bare datetime separator as an epoch date", () => {
  expect(formatFormAnswer({ value: "T", type: "datetime" }, { locale: "en-US" })).toBe("T");
  expect(formatFormAnswer({ value: "2026-01-19T00:30", type: "datetime" }, { locale: "en-US" })).toBe("Jan 19, 2026, 12:30 AM");
});
