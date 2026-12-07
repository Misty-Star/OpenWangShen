import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store.ts";
test("import preserves conflicts, provenance and repeated people; retry is idempotent", () => {
  const s = new Store(":memory:");
  const head =
    "平台,来源,模块,条目序号,字段,内容,字段键,类型,是否敏感,是否必填";
  const csv = [
    head,
    "A,X,个人信息,,姓名,甲,name,text,,",
    "B,Y,个人信息,,姓名,甲,name,text,,",
    "C,Z,个人信息,,姓名,乙,name,text,,",
    "A,X,家庭成员,1,姓名,丙,name,text,,",
    "A,X,家庭成员,2,姓名,丁,name,text,,",
    'A,X,其他,,备注,"多行,内容\n第二行",,text,,',
    "A,X,个人信息,,地址,,,text,,",
  ].join("\n");
  assert.deepEqual(s.import(csv, "sample"), {
    rows: 7,
    added: 5,
    empty: 1,
    conflicts: 1,
  });
  assert.equal(s.import(csv, "sample").added, 0);
  assert.equal(s.db.prepare("select count(*) n from origins").get().n, 7);
});
