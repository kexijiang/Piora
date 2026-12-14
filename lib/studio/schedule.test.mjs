import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const parent = join(tmpdir(), "piora-studio-clock-");
const home = mkdtempSync(parent);
process.env.PI_CODING_AGENT_DIR = home;
const jiti = createJiti(import.meta.url);
const { nextTick, enableRule, tickRules, listRules } = await jiti.import("./rules.ts");
const { write, transact } = await jiti.import("./database.ts");
const { upsertApp } = await jiti.import("./catalog.ts");
const { getRun, queue, control } = await jiti.import("./runs.ts");
test.after(() => {
  assert.ok(home.startsWith(parent) && home.length === parent.length + 6);
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const check = (timezone, time, from, expected, frequency = "daily") => {
  const t = { kind:"time", frequency, time, timezone };
  assert.equal(nextTick(t, Date.parse(from)), Date.parse(expected), [timezone, time, from, frequency].join(" "));
};

test("a missing hour skips that local date and preserves the chosen minute for hourly work", () => {
  check("America/New_York", "02:30", "2027-03-14T06:30Z", "2027-03-15T06:30Z");
  check("America/New_York", "02:30", "2027-03-14T06:30Z", "2027-03-14T07:30Z", "hourly");
  check("Europe/Paris", "02:30", "2027-03-28T00:30Z", "2027-03-29T00:30Z");
  check("Australia/Lord_Howe", "02:10", "2027-10-02T15:10Z", "2027-10-03T15:10Z");
  check("Australia/Lord_Howe", "02:10", "2027-10-02T15:10Z", "2027-10-02T16:10Z", "hourly");
  check("Australia/Lord_Howe", "02:35", "2027-10-02T15:10Z", "2027-10-02T15:35Z");
});

test("a repeated local slot has exactly one instant on both sides of UTC", () => {
  check("America/New_York", "01:30", "2027-11-07T05:12Z", "2027-11-07T05:30Z");
  check("America/New_York", "01:30", "2027-11-07T06:12Z", "2027-11-08T06:30Z");
  check("America/New_York", "01:30", "2027-11-07T06:12Z", "2027-11-07T07:30Z", "hourly");
  check("Europe/Paris", "02:30", "2027-10-31T00:05Z", "2027-10-31T00:30Z");
  check("Europe/Paris", "02:30", "2027-10-31T00:30Z", "2027-11-01T01:30Z");
  check("Australia/Lord_Howe", "01:40", "2027-04-03T14:10Z", "2027-04-03T14:40Z");
  check("Australia/Lord_Howe", "01:40", "2027-04-03T15:02Z", "2027-04-04T15:10Z");
});

test("fractional offsets, New Year, a skipped civil day and the Monday boundary use the saved zone", () => {
  check("Asia/Shanghai", "00:30", "2026-12-31T15:30Z", "2026-12-31T16:30Z");
  check("Asia/Shanghai", "00:30", "2026-12-31T16:29:59.999Z", "2026-12-31T16:30Z");
  check("Asia/Shanghai", "00:30", "2026-12-31T16:30Z", "2027-01-01T16:30Z");
  check("Asia/Shanghai", "00:30", "2026-12-31T16:30Z", "2027-01-03T16:30Z", "weekdays");
  check("Asia/Shanghai", "00:30", "2026-12-31T16:30Z", "2027-01-03T16:30Z", "weekly");
  check("Asia/Kathmandu", "12:04", "2026-12-31T18:17Z", "2026-12-31T18:19Z", "hourly");
  check("Pacific/Chatham", "00:30", "2026-12-31T09:30Z", "2026-12-31T10:45Z");
  check("Pacific/Apia", "09:00", "2011-12-29T19:30Z", "2011-12-30T19:00Z");
  check("Pacific/Apia", "09:00", "2011-12-29T19:30Z", "2012-01-01T19:00Z", "weekdays");
  check("UTC", "00:00", "2028-02-28T23:59Z", "2028-02-29T00:00Z");
  assert.equal(nextTick({ kind:"git" }, Date.now()), undefined);
});

test("advancing the schedule across a clock change does not roll back the current run or repeat it", async () => {
  const app = write(db => upsertApp(db, { spec:{ title:"Clock", steps:[{ kind:"text", title:"Event", text:"{{@event}}" }] } }));
  const rule = await enableRule({
    appId:app.id, appRevision:app.revision, inputs:{}, authorize:true, name:"At :30", dayLimit:48,
    trigger:{ kind:"time", frequency:"hourly", time:"02:30", timezone:"America/New_York" },
  }, Date.parse("2027-03-14T06:00Z"));
  const latest = () => transact(db => listRules(db, true)[0]);
  const pending = () => transact(db => queue(db).map(key => getRun(db, key)));
  const advance = async (iso, next) => {
    const at = Date.parse(iso);
    await Promise.all([tickRules(at), tickRules(at)]);
    const [run] = pending();
    assert.equal(pending().length, 1);
    assert.equal(run.ruleId, rule.id);
    assert.equal(run.event, new Date(at).toISOString());
    assert.equal(latest().next, Date.parse(next));
    assert.equal(latest().issue, undefined);
    write(db => control(db, run.id, run.revision, "cancel"));
    await tickRules(at + 900);
    assert.deepEqual(pending(), []);
  };
  await advance("2027-03-14T06:30Z", "2027-03-14T07:30Z");
  await advance("2027-03-14T07:30Z", "2027-03-14T08:30Z");
  const time = Date.parse("2027-11-07T05:02Z");
  await enableRule({ ...latest(), authorize:true }, time);
  await advance("2027-11-07T05:30Z", "2027-11-07T07:30Z");
  await tickRules(Date.parse("2027-11-07T06:30Z"));
  assert.deepEqual(pending(), []);
  await advance("2027-11-07T07:30Z", "2027-11-07T08:30Z");
});
