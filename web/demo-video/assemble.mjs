// Assemble the Aevum Pay demo video from real testnet UI screenshots + TTS narration.
// Each scene: zoompan (slow Ken Burns) over its shots with 0.5s crossfades,
// narration audio + a short silent tail so each shot is readable.
// Output: demo-video/aevum-pay-demo.mp4 (1280x720, ~2:03).
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";

const SHOTS = new URL("../demo-shots/", import.meta.url).pathname;
const AUDIO = new URL("./audio/", import.meta.url).pathname;
const OUT = new URL("./", import.meta.url).pathname;
const FPS = 25;

const SCENES = [
  { name: "title", shots: ["title-card.png"], tail: 2 },
  { name: "landing", shots: ["01-landing.png", "01b-landing-connected.png"], tail: 4 },
  { name: "create", shots: ["02-create-form.png", "03-invoice-qr.png"], tail: 4 },
  { name: "standard", shots: ["04-pay-standard.png", "04b-pay-standard-progress.png", "05-paid-standard.png"], tail: 4 },
  { name: "gasless", shots: ["06-pay-gasless.png", "07-paid-gasless.png"], tail: 4 },
  { name: "agents", shots: ["08-agents-register.png", "09-agents-list.png", "09b-agents-approved.png"], tail: 4 },
  { name: "agent-pay", shots: ["10-agent-pay.png", "11-agent-paid.png", "12-agents-before-revoke.png", "13-agents-revoked.png"], tail: 4 },
  { name: "dashboard", shots: ["14-dashboard.png", "15-activity.png", "16-receipt.png"], tail: 4 },
  { name: "end", shots: ["end-card.png"], tail: 2 },
];

function probeDur(file) {
  const out = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file], { encoding: "utf8" });
  return parseFloat(out.trim());
}
function run(cmd, args) {
  const r = spawnSync(cmd, args, { stdio: "pipe", encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`FAILED: ${cmd} ${args.join(" ").slice(0, 200)}`);
    console.error((r.stderr || "").slice(-1500));
    process.exit(1);
  }
  return r.stdout;
}

mkdirSync(`${OUT}clips`, { recursive: true });
const clipFiles = [];

for (const scene of SCENES) {
  const audioFile = `${AUDIO}${scene.name}.mp3`;
  const audioDur = probeDur(audioFile);
  const videoDur = audioDur + scene.tail;
  const n = scene.shots.length;
  const xfade = 0.5;
  // Each shot clip duration so that after (n-1) crossfades the total = videoDur.
  const clipDur = (videoDur + xfade * (n - 1)) / n;
  const frames = Math.round(clipDur * FPS);

  const inputs = [];
  const filters = [];
  scene.shots.forEach((shot, i) => {
    inputs.push("-loop", "1", "-i", `${SHOTS}${shot}`);
    // Slow zoom 1.00 -> 1.07 over the clip, centered.
    filters.push(
      `[${i}:v]scale=2560:1440,zoompan=z='1+0.07*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1280x720:fps=${FPS},format=yuv420p,settb=AVTB[v${i}]`
    );
  });
  // Chain xfades.
  let last = "v0";
  let cum = clipDur;
  for (let i = 1; i < n; i++) {
    const off = (cum - xfade).toFixed(3);
    filters.push(`[${last}][v${i}]xfade=transition=fade:duration=${xfade}:offset=${off}[vx${i}]`);
    last = `vx${i}`;
    cum += clipDur - xfade;
  }
  // Audio: narration + silence pad to the video length.
  const aIdx = n;
  inputs.push("-i", audioFile);
  filters.push(`[${aIdx}:a]apad=whole_dur=${videoDur.toFixed(3)},atrim=0:${videoDur.toFixed(3)}[aout]`);

  const clip = `${OUT}clips/${scene.name}.mp4`;
  run("ffmpeg", [
    "-y", ...inputs,
    "-filter_complex", filters.join(";"),
    "-map", `[${last}]`, "-map", "[aout]",
    "-t", videoDur.toFixed(3),
    "-c:v", "libx264", "-preset", "medium", "-crf", "20",
    "-c:a", "aac", "-b:a", "128k",
    "-video_track_timescale", "25",
    clip,
  ]);
  console.log(`scene ${scene.name}: audio ${audioDur.toFixed(2)}s + tail ${scene.tail}s = video ${videoDur.toFixed(2)}s (${n} shot${n > 1 ? "s" : ""})`);
  clipFiles.push(clip);
}

// Concat scenes, then fade in/out.
const listFile = `${OUT}clips/concat.txt`;
writeFileSync(listFile, clipFiles.map((f) => `file '${f}'`).join("\n"));
const total = SCENES.reduce((s, sc) => s + probeDur(`${AUDIO}${sc.name}.mp3`) + sc.tail, 0);
run("ffmpeg", [
  "-y", "-f", "concat", "-safe", "0", "-i", listFile,
  "-vf", `fade=t=in:st=0:d=0.8,fade=t=out:st=${(total - 1).toFixed(2)}:d=1.0`,
  "-af", `afade=t=in:st=0:d=0.5,afade=t=out:st=${(total - 1).toFixed(2)}:d=1.0`,
  "-c:v", "libx264", "-preset", "medium", "-crf", "20",
  "-c:a", "aac", "-b:a", "128k",
  `${OUT}aevum-pay-demo.mp4`,
]);
console.log(`\nDONE: ${OUT}aevum-pay-demo.mp4 (target ~${total.toFixed(1)}s)`);
