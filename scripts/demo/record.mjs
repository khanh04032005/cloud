#!/usr/bin/env node
// Record the Razzia demo video on a private virtual display (Xvfb), so the
// user's own desktop and browser profile never appear in the video.
//
//   node scripts/demo/record.mjs setup    # open a clean Chromium on the real screen:
//                                         # log in to /manager and Grafana once (12 h token)
//   node scripts/demo/record.mjs dry      # run every scene without recording
//   node scripts/demo/record.mjs rec      # run and record to ~/Videos/razzia-demo-<date>.mp4
//   SCENES=4,5 node scripts/demo/record.mjs dry   # only some scenes
//
// Needs: Xvfb, chromium, alacritty, xdotool, ffmpeg, kubectl, aws, k6,
// and the helper pod razzia-demo-psql (see docs/VIDEO_DEMO_KICHBAN.md).
// Passwords are never read or typed by this script.
import { execFileSync, execSync, spawn } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const MODE = process.argv[2] ?? "dry"
const SCENES = (process.env.SCENES ?? "0,1,2,3,4,5,6,7").split(",").map(Number)
// Virtual display when Xvfb exists; otherwise the real screen (do not touch it while
// recording). On the real screen the XFCE top panel (OY px) is cropped out.
const VIRTUAL = MODE !== "setup" && !process.env.DEMO_REAL && existsSync("/usr/bin/Xvfb")
const DISPLAY = VIRTUAL ? ":99" : process.env.DISPLAY
const OY = VIRTUAL ? 0 : Number(process.env.DEMO_PANEL ?? 27)
const SH = 1080 - OY
const PROFILES = join(homedir(), ".cache/razzia-demo")
const WORK = join(PROFILES, "run")
const GRAFANA_PORT = 3300
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => console.log(`[${new Date().toTimeString().slice(0, 8)}]`, ...a)

const children = []
const sh = (cmd) => execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()
const bg = (cmd, args, opts = {}) => {
  const p = spawn(cmd, args, { cwd: ROOT, stdio: "ignore", env: { ...process.env, DISPLAY }, ...opts })
  children.push(p)
  return p
}
const cleanup = () => {
  for (const p of children.reverse()) {
    try { p.kill("SIGTERM") } catch {}
  }
}
process.on("exit", cleanup)
process.on("SIGINT", () => process.exit(130))

const ALB = sh("kubectl -n razzia get ingress razzia -o jsonpath='{.status.loadBalancer.ingress[0].hostname}'")
const BASE = `http://${ALB}`
const GRAFANA = `http://localhost:${GRAFANA_PORT}`
const PROM = "http://localhost:3301"
const QUIZ = JSON.parse(readFileSync(join(ROOT, "role-d/questions/demo-cloud-vi.json"), "utf8"))
const CORRECT = QUIZ.questions.map((q) => q.answers[q.solutions[0]])

// ---------- Chromium over the DevTools protocol ----------
const CHROME_FLAGS = [
  "--no-first-run", "--no-default-browser-check", "--password-store=basic",
  "--disable-features=HttpsUpgrades,HttpsFirstBalancedModeAutoEnable,Translate,MediaRouter",
  "--disable-session-crashed-bubble", "--hide-crash-restore-bubble", "--lang=vi",
  "--autoplay-policy=no-user-gesture-required", "--force-device-scale-factor=1",
]

async function chrome(name, port, url, { x = 0, y = 0, w = 960, h = 1080, extra = [] } = {}) {
  const dir = join(PROFILES, name)
  mkdirSync(dir, { recursive: true })
  bg("chromium", [
    ...CHROME_FLAGS, `--user-data-dir=${dir}`, `--remote-debugging-port=${port}`,
    `--class=demo-${name}`, `--window-position=${x},${y}`, `--window-size=${w},${h}`, ...extra, url,
  ])
  let page
  for (let i = 0; i < 100 && !page; i++) {
    await sleep(200)
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      page = list.find((t) => t.type === "page")
    } catch {}
  }
  if (!page) throw new Error(`chromium ${name} did not start`)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let seq = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data)
    if (d.id && pending.has(d.id)) {
      const { res, rej } = pending.get(d.id)
      pending.delete(d.id)
      d.error ? rej(new Error(d.error.message)) : res(d.result)
    }
  }
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = ++seq
    pending.set(id, { res, rej })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "eval failed")
    return r.result.value
  }
  const tab = {
    name, send, ev,
    win: null,
    async nav(u) { await send("Page.navigate", { url: u }); await sleep(2500) },
    async reload() { await send("Page.reload", {}); await sleep(2500) },
    text: () => ev("document.body ? document.body.innerText : ''"),
    // Click the first visible element matching selector (and text, if given),
    // with an amber ring so the viewer sees where the "mouse" went.
    async click(selector, text = null, exact = false) {
      return ev(`(() => {
        const want = ${JSON.stringify(text)}, exact = ${exact}
        const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => {
          if (!e.offsetParent && getComputedStyle(e).position !== "fixed") return false
          if (want === null) return true
          const t = e.innerText.trim()
          return exact ? t === want : t.includes(want)
        })
        if (!el) return false
        el.scrollIntoView({ block: "center" })
        const r = el.getBoundingClientRect(), ring = document.createElement("div")
        Object.assign(ring.style, { position: "fixed", left: r.left + r.width / 2 - 26 + "px",
          top: r.top + r.height / 2 - 26 + "px", width: "52px", height: "52px", borderRadius: "50%",
          border: "5px solid #f59e0b", zIndex: 2147483647, pointerEvents: "none",
          transition: "transform .7s, opacity .7s" })
        document.body.appendChild(ring)
        setTimeout(() => { ring.style.transform = "scale(1.8)"; ring.style.opacity = "0" }, 350)
        setTimeout(() => ring.remove(), 1200)
        setTimeout(() => el.click(), 250)
        return true
      })()`)
    },
    async waitClick(selector, text, timeout = 30000, exact = false) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (await tab.click(selector, text, exact)) { await sleep(600); return true }
        await sleep(400)
      }
      return false
    },
    async waitText(re, timeout = 30000) {
      const end = Date.now() + timeout
      while (Date.now() < end) {
        if (re.test(await tab.text().catch(() => ""))) return true
        await sleep(500)
      }
      return false
    },
    async type(selector, value) {
      await ev(`document.querySelector(${JSON.stringify(selector)}).focus()`)
      for (const ch of value) { await send("Input.insertText", { text: ch }); await sleep(70) }
    },
  }
  return tab
}

// ---------- X windows (no window manager on the virtual display) ----------
const xdo = (...args) => execFileSync("xdotool", args, { env: { ...process.env, DISPLAY }, encoding: "utf8" }).trim()
const findWin = async (cls) => {
  for (let i = 0; i < 60; i++) {
    try {
      const ids = xdo("search", "--onlyvisible", "--class", cls).split("\n").filter(Boolean)
      if (ids.length) return ids.at(-1)
    } catch {}
    await sleep(250)
  }
  throw new Error(`window ${cls} not found`)
}
const place = (win, x, y, w, h) => {
  // y and h are given for a 1080 px screen; squeeze them below the panel.
  const yy = OY + Math.round((y * SH) / 1080), hh = Math.round((h * SH) / 1080)
  xdo("windowmove", win, x, yy); xdo("windowsize", win, w, hh)
  if (VIRTUAL) xdo("windowraise", win)
  else { try { xdo("windowactivate", "--sync", win) } catch { xdo("windowraise", win) } }
}

// ---------- demo terminal ----------
let termIn, termOut
async function terminal() {
  mkdirSync(WORK, { recursive: true })
  termIn = join(WORK, "in.fifo")
  termOut = join(WORK, "out.fifo")
  for (const f of [termIn, termOut]) { rmSync(f, { force: true }); execFileSync("mkfifo", [f]) }
  bg("alacritty", [
    "--class", "demo-term", "-o", "window.decorations=\"None\"", "-o", "font.size=15",
    "-o", "window.padding={x=18,y=14}", "-o", "colors.primary.background=\"#0b1220\"",
    "-e", "bash", "scripts/demo/term.sh",
  ], { env: { ...process.env, DISPLAY, DEMO_IN: termIn, DEMO_OUT: termOut } })
  return findWin("demo-term")
}
async function term(kind, payload = "") {
  writeFileSync(termIn, `${kind}\t${payload}\n`)
  await readFile(termOut, "utf8") // async: browser loops keep running meanwhile
}
const cmd = (c, pauseMs = 1800) => term("cmd", c).then(() => sleep(pauseMs))
const note = (t, pauseMs = 1500) => term("note", t).then(() => sleep(pauseMs))

// ---------- helpers on the cluster (hidden from the video) ----------
const sqlValue = (q) => sh(`kubectl -n razzia exec razzia-demo-psql -- sh -c 'psql "\${DBURL/sslmode=no-verify/sslmode=require}" -Atc "${q}"'`)

// ---------- the show ----------
async function main() {
  if (MODE === "setup") return setup()

  sh("kubectl -n razzia get pod razzia-demo-psql")
  if (VIRTUAL) { bg("Xvfb", [DISPLAY, "-screen", "0", "1920x1080x24", "-nolisten", "tcp"]); await sleep(1500) }
  log(VIRTUAL ? "virtual display :99" : `real screen ${DISPLAY}, panel ${OY}px cropped`)
  bg("kubectl", ["-n", "monitoring", "port-forward", "svc/kps-grafana", `${GRAFANA_PORT}:80`])
  bg("kubectl", ["-n", "monitoring", "port-forward", "svc/kps-kube-prometheus-stack-prometheus", "3301:9090"])

  const cards = await chrome("cards", 9331, `file://${ROOT}/scripts/demo/cards.html#title`, { w: 1920, h: 1080, extra: ["--kiosk"] })
  cards.win = await findWin("demo-cards")
  const host = await chrome("host", 9332, `${BASE}/manager/config`, { w: 960, h: 1080 })
  host.win = await findWin("demo-host")
  const player = await chrome("player", 9333, `${BASE}/`, { x: 0, y: 540, w: 960, h: 540 })
  player.win = await findWin("demo-player")
  const tw = await terminal()

  const L = {
    card: () => place(cards.win, 0, 0, 1920, 1080),
    termFull: () => place(tw, 0, 0, 1920, 1080),
    split: () => { place(host.win, 0, 0, 960, 1080); place(tw, 960, 0, 960, 1080) },
    game: () => { place(host.win, 0, 0, 960, 600); place(player.win, 0, 600, 960, 480); place(tw, 960, 0, 960, 1080) },
    browserFull: () => place(host.win, 0, 0, 1920, 1080),
  }
  const card = async (id, ms = 4000, steps = 0) => {
    await cards.ev(`show(${JSON.stringify(id)})`)
    L.card()
    for (let i = 0; i < steps; i++) { await sleep(2200); await cards.ev(`step(${JSON.stringify(id)}, ${i})`) }
    await sleep(ms)
  }

  // Vietnamese UI in both profiles (i18next caches the language in localStorage).
  for (const t of [host, player]) { await t.ev("localStorage.setItem('i18nextLng', 'vi')"); await t.reload() }
  // Preflight: manager session must exist in the host profile.
  if (!(await host.waitText(/Trò chơi|Cấu hình/, 15000))) {
    throw new Error("host profile is not logged in: run `node scripts/demo/record.mjs setup` first")
  }
  await term("hide", `export BASE_URL=${BASE} MAX_DURATION=10m SOCKET_MS=600000`)
  L.card()
  await sleep(1500)

  let ffmpeg
  const out = join(homedir(), "Videos", `razzia-demo-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}.mp4`)
  if (MODE === "rec") {
    mkdirSync(dirname(out), { recursive: true })
    ffmpeg = spawn("ffmpeg", ["-y", "-loglevel", "error", "-f", "x11grab", "-draw_mouse", "0", "-framerate", "30",
      "-video_size", `1920x${SH}`, "-i", `${DISPLAY}+0,${OY}`,
      "-vf", `pad=1920:1080:0:${Math.floor(OY / 2)}:color=0x0b1220`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
      "-pix_fmt", "yuv420p", out], { stdio: ["pipe", "inherit", "inherit"] })
    await sleep(1000)
    log("recording ->", out)
  }

  const ctx = { cards, host, player, L, card }
  const scenes = { 0: scene0, 1: scene1, 2: scene2, 3: scene3, 4: scene4, 5: scene5, 6: scene6, 7: scene7 }
  try {
    for (const n of SCENES) { log("scene", n); await scenes[n](ctx) }
  } finally {
    if (ffmpeg) {
      ffmpeg.stdin.write("q")
      await new Promise((r) => ffmpeg.on("exit", r))
      log("saved", out)
    }
  }
}

async function scene0({ card }) { await card("title", 7000) }
async function scene1({ card }) { await card("problem", 4000, 3) }

async function scene2({ card, L }) {
  await card("s2", 3500)
  await term("clear"); L.termFull()
  await note("Node EC2 trên 2 AZ, trộn On-Demand và Spot (Elasticity, Data center)")
  await cmd("kubectl get nodes -L topology.kubernetes.io/zone,node.kubernetes.io/instance-type,eks.amazonaws.com/capacityType", 4000)
  await note("Mỗi pod có IP thật trong VPC 10.0.0.0/16 nhờ AWS VPC CNI (Networking)")
  await cmd("kubectl -n razzia get pods -o custom-columns=POD:.metadata.name,IP:.status.podIP,ZONE:.metadata.labels.topology\\.kubernetes\\.io/zone", 4000)
  await note("ALB định tuyến WebSocket, HPA 2–6 pod theo CPU 60%, PDB giữ ít nhất 1 pod socket")
  await cmd("kubectl -n razzia get ingress,hpa,pdb", 4500)
  await term("clear")
  await note("Người dùng vào qua ALB; readiness của pod socket kiểm tra cả Postgres (RDS) và Redis")
  await cmd('curl -s -o /dev/null -w "ALB -> razzia-web: HTTP %{http_code}\\n" $BASE_URL/', 1000)
  await cmd("kubectl -n razzia exec deploy/razzia-socket -c socket -- wget -qO- localhost:3001/health/ready; echo", 2500)
  await note("Máy ảo chạy trên Nitro (KVM), mạng ENA, đĩa NVMe; t3 là dòng burstable (Hypervisor)")
  await cmd('aws ec2 describe-instance-types --instance-types t3.small m7i-flex.large c7i-flex.large --query "InstanceTypes[].[InstanceType,Hypervisor,NetworkInfo.EnaSupport,EbsInfo.NvmeSupport,BurstablePerformanceSupported]" --output table', 4500)
  await note("Hạ tầng khai báo bằng Terraform, ứng dụng triển khai bằng Helm (IaC)")
  await cmd("terraform -chdir=infra/envs/dev state list | wc -l", 1500)
  await cmd("helm -n razzia list", 4000)
}

let quizStamp
async function scene3({ card, L, host }) {
  await card("s3", 3500)
  quizStamp = new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })
  const file = "/tmp/demo-cloud-vi.json"
  writeFileSync(file, JSON.stringify({ ...QUIZ, subject: `${QUIZ.subject} (${quizStamp})` }, null, 2))
  await term("hide", `export QUIZ=${file}`)
  await host.nav(`${BASE}/manager/config`)
  await term("clear"); L.split()
  await sleep(2500)
  await note("Trước khi upload: trang Manager chưa có bộ đề demo lúc " + quizStamp)
  await note("Upload file đề lên S3: sự kiện ObjectCreated gọi Lambda import")
  await cmd("aws s3 cp $QUIZ s3://razzia-imports-f4c0/imports/demo-$(date +%H%M%S).json", 2000)
  await cmd("sleep 10; aws logs tail /aws/lambda/razzia-import-questions-f4c0 --since 1m --format short | grep REPORT | cut -c1-110", 2500)
  await note("Lambda chạy trong VPC, ghi đề vào RDS. Cùng key + ETag gửi lại thì không nhân đôi")
  await host.reload()
  const found = await host.waitText(new RegExp(quizStamp.replace(":", ".")), 20000)
  log("quiz visible on manager:", found)
  await host.click("button", `(${quizStamp})`)
  await sleep(3500)
}

async function scene4({ card, L, host, player }) {
  await card("s4", 4500)
  await host.nav(`${BASE}/manager/config`)
  await host.waitClick("button", `(${quizStamp})`, 15000)
  await host.waitClick("button", "Bắt đầu trò chơi", 10000)
  await sleep(3000)
  const pin = sqlValue("select invite_code from rooms order by created_at desc limit 1")
  log("PIN", pin)
  await term("clear"); L.game()
  await term("hide", `export PIN=${pin}`)
  await note(`Phòng ${pin} đã tạo trên màn hình host. Cho 30 người chơi giả (k6) vào phòng`)
  await cmd("INVITE_CODES=$PIN SMOKE_VUS=30 ANSWER_MODE=random k6 run -q role-d/load/k6/player.js &> /tmp/razzia-k6.log &", 500)
  await player.nav(`${BASE}/?pin=${pin}`)
  await player.waitText(/./, 5000)
  await sleep(1500)
  await player.type("input", "Nhóm 07 (người thật)")
  await player.waitClick("button", "Gửi", 10000)
  await host.waitText(/\b31\b/, 60000)
  await note("Host thấy 31 người: 30 k6 và 1 người chơi thật ở cửa sổ dưới")
  await cmd("owned-rooms", 1500)

  // Player: answer each question correctly a few seconds after it opens.
  let playing = true
  let failoverDone = false
  const answered = new Set()
  const playerLoop = (async () => {
    while (playing) {
      for (const [i, a] of CORRECT.entries()) {
        if (answered.has(i)) continue
        // Hold question 2 until the pod is deleted, so the round is still open.
        if (i === 1 && !failoverDone) continue
        const visible = await player.ev(`[...document.querySelectorAll("button")].some((b) => b.offsetParent && b.innerText.trim().split("\\n").at(-1).trim() === ${JSON.stringify(a)})`).catch(() => false)
        if (visible) { await sleep(2500); if (await player.click("button", a)) answered.add(i) }
      }
      await sleep(700)
    }
  })()

  // Host: start, then press "Tiếp" after results/leaderboard; never press "Bỏ qua".
  await host.waitClick("button", "Bắt đầu trò chơi", 10000)
  let q = 0, inAnswer = false, killed = false, lastChange = Date.now(), lastText = ""
  while (true) {
    const t = await host.text().catch(() => "")
    if (t !== lastText) { lastText = t; lastChange = Date.now() }
    if (q >= QUIZ.questions.length && /Thoát/.test(t)) break
    if (/Bỏ qua/.test(t)) {
      if (!inAnswer) { inAnswer = true; q++; log("question", q) }
      if (q === 2 && !killed) { killed = true; await failover(); failoverDone = true; lastChange = Date.now() }
    } else if (/Tiếp/.test(t)) {
      inAnswer = false
      await sleep(3500)
      await host.click("button", "Tiếp", true)
      await sleep(1500)
    }
    if (Date.now() - lastChange > 45000) { log("host stalled, reloading"); await note("Host đứng quá 45 s: tải lại trang host (manager:reconnect)"); await host.reload(); lastChange = Date.now() }
    await sleep(800)
  }
  playing = false
  await playerLoop
  log("player answered", answered.size, "of", CORRECT.length)
  await sleep(5000)
  await term("clear")
  await note("Ván kết thúc. Tổng kết của 30 người chơi k6 (người ở pod bị xóa tự nối lại):")
  await cmd("wait; grep -E 'answers_(sent|accepted)|player_failures|reconnect_ms' /tmp/razzia-k6.log | sed 's/  */ /g' | cut -c1-95", 7000)

  async function failover() {
    await note("Câu 2 đang mở (60 s), người chơi thật chưa trả lời. Pod nào đang giữ lease của phòng?")
    await cmd("owned-rooms", 600)
    await cmd(`sql -c "select invite_code, status, owner_epoch from rooms where invite_code='$PIN'"`, 800)
    await note("Xóa đúng pod đang điều phối phòng, ngay giữa câu hỏi")
    await cmd("kubectl -n razzia delete pod $(owned-rooms | awk '/owned_rooms=[1-9]/{print $1}') --wait=false", 1500)
    await cmd("kubectl -n razzia get pods -l app.kubernetes.io/component=socket", 1000)
    await note("Chờ lease Redis hết hạn (TTL 9 s), pod còn lại giành phòng")
    await cmd("sleep 12; owned-rooms", 1000)
    await cmd(`sql -c "select invite_code, status, owner_epoch from rooms where invite_code='$PIN'"`, 1500)
    await note("owner_epoch tăng 1 → 2: fencing trên Postgres chặn pod cũ ghi tiếp. Câu 2 vẫn mở, ván chạy tiếp")
  }
}

async function scene5({ card, L }) {
  await card("s5", 3500)
  await term("clear"); L.termFull()
  await note("Outbox publisher → Kafka → score worker và stats worker; lag = 0 là đã xử lý hết")
  await cmd("kafka-metrics", 3500)
  await note("Kiểm toán: điểm trong RDS khớp từng đáp án, kể cả sau khi vừa xóa pod (mong đợi 0 dòng)")
  await cmd("sql -f - < role-d/experiments/score-audit.sql", 3500)
  await note("Số đáp án lưu trong RDS theo từng câu: không câu nào bị mất, kể cả câu 2 (xóa pod) và câu 3 (ngay sau đó)")
  await cmd(`sql -c "select r.position as cau, r.status, count(a.player_id) as dap_an from rounds r join rooms m on m.id = r.room_id left join answers a on a.round_id = r.id where m.invite_code = '$PIN' group by r.position, r.status order by 1"`, 3500)
  await note("Lambda export ghi kết quả ván vừa chơi ra S3 (CSV)")
  await cmd(`ROOM=$(sql -Atc "select id from rooms where invite_code='$PIN'")`, 500)
  await cmd(`aws lambda invoke --function-name razzia-export-results-f4c0 --cli-binary-format raw-in-base64-out --payload "{\\"roomId\\":\\"$ROOM\\"}" /tmp/razzia-export.json > /dev/null; cat /tmp/razzia-export.json; echo`, 3000)
  await cmd("aws s3 ls s3://razzia-exports-f4c0/ --recursive | tail -n 2", 4000)
}

async function scene6({ card, L, host }) {
  await card("s6", 3500)
  const panes = {
    a: {
      datasource: "prometheus",
      queries: [
        { refId: "A", expr: "sum by (pod) (razzia_connections)", datasource: { type: "prometheus", uid: "prometheus" } },
        { refId: "B", expr: "sum by (pod) (razzia_owned_rooms)", datasource: { type: "prometheus", uid: "prometheus" } },
      ],
      range: { from: "now-15m", to: "now" },
    },
  }
  await host.nav(`${GRAFANA}/explore?schemaVersion=1&orgId=1&panes=${encodeURIComponent(JSON.stringify(panes))}`)
  if (/Log in|Đăng nhập|Email or username|password/i.test(await host.text())) {
    // No Grafana session in the demo profile: Prometheus' own graph UI needs no login.
    log("grafana not logged in: using Prometheus UI")
    for (const expr of ["sum by (pod) (razzia_connections)", "sum by (pod) (razzia_owned_rooms)"]) {
      await host.nav(`${PROM}/query?g0.expr=${encodeURIComponent(expr)}&g0.tab=graph&g0.range_input=15m`)
      L.browserFull()
      await sleep(9000)
    }
  } else {
    L.browserFull()
    await sleep(9000)
    await host.nav(`${GRAFANA}/d/razzia-role-d?orgId=1&from=now-15m&to=now`)
    await sleep(8000)
  }
  await card("compare", 12000)
}

async function scene7({ card }) {
  await card("cost", 9000)
  await card("limits", 9000)
  await card("end", 8000)
}

async function setup() {
  log("opening a clean Chromium on your screen; log in to Manager (tab 1) and Grafana (tab 2), then close the window")
  bg("kubectl", ["-n", "monitoring", "port-forward", "svc/kps-grafana", `${GRAFANA_PORT}:80`])
  await sleep(2000)
  const dir = join(PROFILES, "host")
  mkdirSync(dir, { recursive: true })
  const p = spawn("chromium", [...CHROME_FLAGS, `--user-data-dir=${dir}`, `${BASE}/manager`, `${GRAFANA}/login`], { stdio: "ignore" })
  await new Promise((r) => p.on("exit", r))
  log("done")
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
