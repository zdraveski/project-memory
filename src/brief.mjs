// The plugin's SessionStart starter: it loads briefing.mjs itself, so a file that fails to load (a bad deploy, a half-written update) says so in one line
// instead of leaving a silent, empty briefing. PROJECT_MEMORY_BRIEFING=0 turns the briefing off: no output at all.
// timing.mjs is loaded guarded, so the failure line below survives a timing.mjs that will not load. The briefing does not: briefing.mjs and every
// other hook script import timing.mjs statically, so a missing or broken one is said in that failure line (a half-written update: reinstall).
const T = await import('./timing.mjs').catch(() => null);
T?.begin('brief');
process.exitCode = 0;
if (process.env.PROJECT_MEMORY_BRIEFING !== '0') {
  process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
  if (Number(process.versions.node.split('.')[0]) < 22) process.stdout.write(`project-memory needs Node 22 or newer, this is Node ${process.versions.node}: the memory hooks may fail until Node is updated.
`);
  try { await (await import('./briefing.mjs')).main({ rethrow: true }); }
  catch (e) { process.stdout.write(`Memory briefing failed (${String(e?.message ?? e).split('\n')[0].slice(0, 200)}). Run "memory doctor", or reinstall the project-memory plugin.\n`); }
} else T?.skip(); // a run that did nothing leaves no timing line
await T?.flush();
