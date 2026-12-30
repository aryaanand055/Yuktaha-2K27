import { College, Registration } from './db.js';

// People type the same college many ways: capitals, dots, "&" or "and". Those count as one without anyone's help.
export const collegeKey = (s) =>
  String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/\(.*?\)/g, ' ').replace(/^the\s/, '').replace(/[^a-z0-9]/g, '');

// Short names our own students use. Admins can merge any others.
const HOME = 'PSG Institute of Technology and Applied Research';
const known = new Map(['psgitech', 'psgitech coimbatore', 'psg i tech', HOME].map((s) => [collegeKey(s), HOME]));

// Returns a function that gives the one name a college is reported under.
export async function collegeNames() {
  const merged = new Map((await College.find().lean()).map((c) => [c._id, c.name]));
  const spellings = await Registration.aggregate([
    { $match: { active: true } }, { $unwind: '$members' }, { $group: { _id: '$members.college', n: { $sum: 1 } } }, { $sort: { n: -1, _id: 1 } },
  ]);
  const common = new Map();
  for (const { _id } of spellings) if (!common.has(collegeKey(_id))) common.set(collegeKey(_id), _id?.trim() || 'Not given');
  return (typed) => {
    const key = collegeKey(typed);
    return merged.get(key) ?? known.get(key) ?? common.get(key) ?? (String(typed ?? '').trim() || 'Not given');
  };
}

const kinds = [['workshop', 'Workshops'], ['technical', 'Technical'], ['non-technical', 'Non-technical']];

// Paid (or free and confirmed) people per college. Someone in two events counts in both, but once under "people".
export async function collegeReport(events) {
  const nameOf = await collegeNames();
  // Each flagship round has its own column, like last season's report.
  const columns = [
    ...kinds.map(([kind, name]) => ({ name, has: (e) => e.kind === kind, stage: 0 })),
    ...events.filter((e) => e.kind === 'flagship').flatMap((e) =>
      e.stages.map((s, i) => ({ name: e.stages.length > 1 ? `${e.title}: ${s.name}` : e.title, has: (x) => x === e, stage: i }))),
  ];
  const byId = new Map(events.map((e) => [String(e._id), e]));
  const rows = new Map();
  const perEvent = new Map();
  const everyone = new Set();
  const cursor = Registration.find({ active: true, $or: [{ status: 'confirmed' }, { stage: { $gt: 0 } }] }, { event: 1, stage: 1, status: 1, 'members.email': 1, 'members.college': 1 }).lean().cursor({ batchSize: 500 });
  for await (const reg of cursor) {
    const event = byId.get(String(reg.event));
    if (!event) continue;
    // A team paid for every round before its current one.
    const reached = reg.status === 'confirmed' ? reg.stage : reg.stage - 1;
    for (const m of reg.members) {
      const name = nameOf(m.college);
      if (!rows.has(name)) rows.set(name, { name, spellings: new Set(), counts: columns.map(() => 0), entries: 0, people: new Set() });
      const row = rows.get(name);
      row.spellings.add(m.college);
      row.people.add(m.email);
      everyone.add(m.email);
      row.entries++;
      columns.forEach((c, i) => { if (c.has(event) && c.stage <= reached) row.counts[i]++; });
      const key = JSON.stringify([name, event.title]);
      perEvent.set(key, (perEvent.get(key) ?? 0) + 1);
    }
  }
  const list = [...rows.values()]
    .map((r) => ({ ...r, spellings: [...r.spellings], people: r.people.size }))
    .sort((a, b) => b.people - a.people || a.name.localeCompare(b.name));
  return {
    columns: columns.map((c) => c.name),
    rows: list,
    total: { counts: columns.map((_, i) => list.reduce((n, r) => n + r.counts[i], 0)), entries: list.reduce((n, r) => n + r.entries, 0), people: everyone.size },
    perEvent: [...perEvent].map(([k, n]) => [...JSON.parse(k), n]).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])),
  };
}

// From now on, every one of these spellings is reported under `name`.
export async function mergeColleges(names, name) {
  const nameOf = await collegeNames();
  const chosen = new Set(names.map(nameOf));
  const typed = await Registration.distinct('members.college');
  const earlier = await College.find({ name: { $in: names } }).lean();
  const keys = new Set([...typed.filter((t) => chosen.has(nameOf(t))), ...names, name].map(collegeKey).concat(earlier.map((c) => c._id)));
  await College.bulkWrite([...keys].filter(Boolean).map((key) => ({ updateOne: { filter: { _id: key }, update: { $set: { name } }, upsert: true } })));
}
