import { readFile, writeFile } from "node:fs/promises"
import {
  encodeConnect,
  encodeEvent,
  engineUrl,
  parseEnginePacket,
  pongFor,
} from "./protocol.js"

const HELP = `Host Razzia 4.0.2 cho k6. Giữ kết nối manager, mở phòng, đóng từng câu.

Bắt buộc:
  BASE_URL=https://quiz.example.com
  MANAGER_PASSWORD=...
  QUIZ_FILE=questions/out/opentrivia-load.json

Tuỳ chọn:
  ROOMS=1
  EXPECTED_PLAYERS=100     tổng người, chia đều cho các phòng
  WAIT_MS=90000            hết giờ thì bắt đầu với số người hiện có
  ADVANCE_DELAY_MS=400     nghỉ giữa màn đáp án và leaderboard
  CODES_FILE=invite-codes.json

In INVITE_CODES=... ngay khi phòng được tạo. Chạy k6 với chuỗi đó
trong lúc process này còn sống. Host tự nối lại khi socket bị đóng;
không chủ động tắt host trước lúc bắt đầu ván.
`

function env(name, fallback = "") {
  return process.env[name] ?? fallback
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function postJson(baseUrl, pathname, body, token) {
  const response = await fetch(new URL(pathname, baseUrl), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  })
  const text = await response.text()

  if (!response.ok) {
    throw new Error(`${response.status} ${pathname} ${text}`)
  }

  return text ? JSON.parse(text) : null
}

function connectManager(baseUrl, token, gameId) {
  const listeners = new Map()
  let ws
  let connected = false
  let stopped = false
  let readyOnce = false
  let retryTimer
  let resolveReady
  let rejectReady

  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })

  function open() {
    if (stopped) {
      return
    }
    ws = new WebSocket(engineUrl(baseUrl))
    const current = ws
    const timer = setTimeout(() => current.close(), 15000)

    current.addEventListener("error", () => {
      if (!readyOnce) {
        stopped = true
        clearTimeout(timer)
        rejectReady(new Error("manager websocket error"))
      }
      current.close()
    })

    current.addEventListener("close", () => {
      clearTimeout(timer)
      connected = false
      if (!readyOnce) {
        stopped = true
        rejectReady(new Error("manager socket closed before login"))
        return
      }
      if (!stopped) {
        console.error(`manager socket closed; reconnecting ${gameId}`)
        retryTimer = setTimeout(open, 1000)
      }
    })

    current.addEventListener("message", (event) => {
      const packet = parseEnginePacket(String(event.data))
      const pong = pongFor(packet)

      if (pong) {
        current.send(pong)
      }

      if (packet.kind === "open") {
        current.send(encodeConnect({ token }))
        return
      }

      if (packet.kind !== "message") {
        return
      }

      if (packet.packet.type === "0") {
        clearTimeout(timer)
        connected = true
        current.send(encodeEvent("manager:reconnect", { gameId }))
        if (!readyOnce) {
          readyOnce = true
          resolveReady()
        }
        return
      }

      if (packet.packet.type === "4") {
        stopped = true
        clearTimeout(timer)
        const error = new Error(
          `manager connect refused ${JSON.stringify(packet.packet.data)}`,
        )
        if (!readyOnce) {
          rejectReady(error)
        } else {
          console.error(error.message)
        }
        current.close()
        return
      }

      if (packet.packet.type === "2" && Array.isArray(packet.packet.data)) {
        const [name, payload] = packet.packet.data
        listeners.get(name)?.(payload)
        if (name === "manager:successReconnect" && payload?.status) {
          listeners.get("game:status")?.(payload.status)
        }
      }
    })
  }

  open()

  return {
    ready,
    on(event, handler) {
      listeners.set(event, handler)
    },
    emit(event, payload) {
      if (!connected) {
        return false
      }
      ws.send(encodeEvent(event, payload))
      return true
    },
    close() {
      stopped = true
      clearTimeout(retryTimer)
      ws.close()
    },
  }
}

async function openRoom(baseUrl, token, quizId) {
  const created = await postJson(
    baseUrl,
    "/api/games",
    { quizzId: quizId },
    token,
  )
  const client = connectManager(baseUrl, token, created.gameId)
  await client.ready
  await sleep(200)

  return { ...created, client, players: 0 }
}

function watchRoom(room, { expected, waitMs, advanceDelay, maxGameMs }) {
  let advancing = false
  let advanceTimer
  let startRequested = false

  const startGame = () => {
    if (
      !room.client.emit("manager:setLock", {
        gameId: room.gameId,
        locked: true,
      })
    ) {
      return
    }
    room.client.emit("manager:startGame", { gameId: room.gameId })
  }

  const finished = new Promise((resolve) => {
    room.client.on("manager:successReconnect", (payload) => {
      clearTimeout(advanceTimer)
      advancing = false
      if (startRequested && payload?.status?.name === "SHOW_ROOM") {
        startGame()
      }
    })

    room.client.on("game:totalPlayers", (count) => {
      room.players = Number(count) || 0
    })

    room.client.on("game:status", (status) => {
      if (!status?.name) {
        return
      }

      if (status.name === "FINISHED" || status.name === "SUMMARY") {
        resolve(room)
        return
      }

      if (advancing) {
        return
      }

      if (
        status.name !== "SHOW_RESPONSES" &&
        status.name !== "SHOW_LEADERBOARD"
      ) {
        return
      }

      advancing = true
      advanceTimer = setTimeout(() => {
        room.client.emit("manager:advance", { gameId: room.gameId })
        advancing = false
      }, advanceDelay)
    })
  })

  const starter = (async () => {
    const deadline = Date.now() + Number(waitMs)

    while (Date.now() < deadline && room.players < expected) {
      await sleep(500)
    }

    if (room.players === 0) {
      // Locking an empty room makes every later join fail with 403 game.locked.
      console.error(
        `Hết WAIT_MS mà phòng ${room.inviteCode} chưa có ai. Không khoá phòng, thoát. ` +
          `Chạy k6 sớm hơn hoặc tăng WAIT_MS.`,
      )
      process.exit(1)
    }

    console.log(
      `start ${room.inviteCode} with ${room.players}/${expected} players`,
    )
    startRequested = true
    startGame()
  })()

  const cap = sleep(maxGameMs).then(() => {
    throw new Error(`timeout ${room.inviteCode} after ${maxGameMs}ms`)
  })

  return Promise.all([starter, Promise.race([finished, cap])]).then(() => room)
}

async function main() {
  if (process.argv.includes("--help")) {
    console.log(HELP)
    return
  }

  const baseUrl = env("BASE_URL")
  const password = env("MANAGER_PASSWORD")
  const quizFile = env("QUIZ_FILE")

  if (!baseUrl || !password || !quizFile) {
    console.error(HELP)
    process.exit(1)
  }

  const roomCount = Number(env("ROOMS", "1"))
  const expectedTotal = Number(env("EXPECTED_PLAYERS", "1"))
  const expectedEach = Math.ceil(expectedTotal / roomCount)
  const waitMs = Number(env("WAIT_MS", "90000"))
  const advanceDelay = Number(env("ADVANCE_DELAY_MS", "400"))
  const maxGameMs = Number(env("MAX_GAME_MS", "600000"))
  const codesFile = env("CODES_FILE", "invite-codes.json")
  const quiz = JSON.parse(await readFile(quizFile, "utf8"))

  const session = await postJson(baseUrl, "/api/auth/session", {})
  const manager = await postJson(
    baseUrl,
    "/api/auth/manager",
    { password },
    session.token,
  )
  const saved = await postJson(baseUrl, "/api/quizz", quiz, manager.token)
  const rooms = []

  for (let index = 0; index < roomCount; index += 1) {
    rooms.push(await openRoom(baseUrl, manager.token, saved.id))
  }

  const payload = {
    quizId: saved.id,
    inviteCodes: rooms.map((room) => room.inviteCode),
    gameIds: rooms.map((room) => room.gameId),
  }

  await writeFile(codesFile, `${JSON.stringify(payload, null, 2)}\n`)
  console.log(`INVITE_CODES=${payload.inviteCodes.join(",")}`)
  console.log(`wrote ${codesFile}`)

  const played = await Promise.all(
    rooms.map((room) =>
      watchRoom(room, {
        expected: expectedEach,
        waitMs,
        advanceDelay,
        maxGameMs,
      }),
    ),
  )

  for (const room of played) {
    room.client.close()
    console.log(`finished ${room.inviteCode}`)
  }

  // The MAX_GAME_MS cap timer would keep the process alive for up to 10 minutes.
  process.exit(0)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
