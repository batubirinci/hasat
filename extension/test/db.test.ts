import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { addRows, createTable, deleteTable, getRows, getTable, listTables, replaceRows, updateTable } from "../src/db";

describe("db", () => {
  it("stores tables and returns rows in index order", async () => {
    const id = await createTable({ name: "t", url: "u", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    await addRows(id, 2, [{ a: "3" }]);
    await addRows(id, 0, [{ a: "1" }, { a: "2" }]);
    expect(await getRows(id)).toEqual([{ a: "1" }, { a: "2" }, { a: "3" }]);

    await replaceRows(id, [{ b: "x" }]);
    expect(await getRows(id)).toEqual([{ b: "x" }]);

    await updateTable(id, { status: "completed", rowCount: 1 });
    expect(await getTable(id)).toMatchObject({ id, name: "t", status: "completed", rowCount: 1 });
    expect((await listTables()).map((t) => t.id)).toContain(id);

    await deleteTable(id);
    expect(await getTable(id)).toBeUndefined();
    expect(await getRows(id)).toEqual([]);
  });

  it("keeps rows of different tables apart", async () => {
    const a = await createTable({ name: "a", url: "", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    const b = await createTable({ name: "b", url: "", kind: "list", createdAt: 1, columns: [], rowCount: 0, status: "running" });
    await addRows(a, 0, [{ v: "a" }]);
    await addRows(b, 0, [{ v: "b" }]);
    expect(await getRows(a)).toEqual([{ v: "a" }]);
  });
});
