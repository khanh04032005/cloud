import http from "k6/http"
import ws from "k6/ws"
import { check, sleep } from "k6"
import { Counter, Rate, Trend } from "k6/metrics"
import {
  encodeConnect,
  encodeEvent,
  engineUrl,
  parseEnginePacket,
  pongFor,
} from "../protocol.js"

const joinMs = new Trend("join_ms", true)
const ackMs = new Trend("answer_ack_ms", true)
const reconnectMs = new Trend("reconnect_ms", true)
const accepted = new Counter("answers_accepted")
const sent = new Counter("answers_sent")
const duplicates = new Counter("duplicate_submissions")
const duplicateAcks = new Counter("duplicate_acks")
const failures = new Rate("player_failures")
// Event-loop lag proxy: server emits game:cooldown via setInterval(1000).
const tickJitter = new Trend("cooldown_jitter_ms", true)

const BASE = __ENV.BASE_URL
const CODES = (__ENV.INVITE_CODES || "")
  .split(",")
  .map((code) => code.trim())
  .filter(Boolean)
const MODE = __ENV.ANSWER_MODE || "random"
const CHOICE_MODE = __ENV.CHOICE_MODE || "random"
const SCENARIO = __ENV.SCENARIO || "play"
const SMOKE_VUS = Number(__ENV.SMOKE_VUS || 0)
const RECONNECT_EVERY = Number(__ENV.RECONNECT_EVERY || 10)
const SOCKET_MS = Number(__ENV.SOCKET_MS || 180000)
const MAX_RECONNECT_ATTEMPTS = Number(__ENV.MAX_RECONNECT_ATTEMPTS || 20)
// BCAST_LOG=1: log receive time of room-wide events; analyse with load/bcast-spread.mjs.
// Use with k6 --console-output=<file> so the lines do not flood the terminal.
const BCAST_LOG = __ENV.BCAST_LOG === "1"
const BCAST_EVENTS = new Set([
  "SHOW_START",
  "SHOW_QUESTION",
  "SELECT_ANSWER",
  "SHOW_RESULT",
])

function stages() {
  if (!__ENV.STAGES) {
    return null
  }

  return __ENV.STAGES.split(",").map((part) => {
    const [duration, target] = part.split(":")
    return { duration, target: Number(target) }
  })
}

const ramp = stages()
const stats = ["avg", "min", "med", "p(90)", "p(95)", "p(99)", "max", "count"]

function buildOptions() {
  if (SMOKE_VUS > 0) {
    return {
      scenarios: {
        players: {
          executor: "per-vu-iterations",
          vus: SMOKE_VUS,
          iterations: 1,
          maxDuration: __ENV.MAX_DURATION || "3m",
        },
      },
      summaryTrendStats: stats,
    }
  }

  if (ramp) {
    return {
      scenarios: {
        players: {
          executor: "ramping-vus",
          stages: ramp,
          gracefulStop: "30s",
        },
      },
      summaryTrendStats: stats,
    }
  }

  return {
    scenarios: {
      players: {
        executor: "constant-vus",
        vus: Number(__ENV.PLAYERS || 20),
        duration: __ENV.DURATION || "3m",
        gracefulStop: "30s",
      },
    },
    summaryTrendStats: stats,
  }
}

export const options = buildOptions()

function noteFailure(message) {
  failures.add(1)
  console.error(message)
}

function answerDelay(timeSeconds) {
  const windowMs = Math.max(1, Number(timeSeconds) || 10) * 1000

  if (MODE === "immediate") {
    return 50
  }

  if (MODE === "end") {
    return Math.max(0, windowMs - 1500)
  }

  // Socket.setTimeout in k6 rejects 0.
  return Math.max(1, Math.floor(Math.random() * windowMs * 0.7))
}

function postJson(pathname, body, token, name) {
  const response = http.post(`${BASE}${pathname}`, JSON.stringify(body ?? {}), {
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    tags: { name },
  })

  return response
}

function runSocket(opts, state) {
  let opened = false
  let reconnected = false
  let shouldReconnect = false
  let finished = false
  let reset = false

  const response = ws.connect(engineUrl(BASE), {}, (socket) => {
    let socketClosed = false
    let lastTick = 0
    const observedWait = new Set()

    const recordAccepted = (key, now) => {
      if (state.acknowledged.has(key)) {
        if (observedWait.has(key)) {
          duplicateAcks.add(1)
        }
        observedWait.add(key)
        return
      }
      observedWait.add(key)
      state.acknowledged.add(key)
      accepted.add(1)
      const sentAt = state.sentAt.get(key)
      if (sentAt) {
        ackMs.add(now - sentAt)
      }
      shouldReconnect = true
      if (opts.stopAfterFirstAnswer) {
        socket.setTimeout(() => socket.close(), 200)
      }
    }

    const handleStatus = (payload, now) => {
      if (payload?.name === "SELECT_ANSWER") {
        const key = Number(state.questionKey) || Number(state.answered.size) + 1
        if (state.answered.has(key)) {
          return
        }
        state.answered.add(key)
        const choices = payload.data?.answers?.length || 1
        const choice =
          CHOICE_MODE === "alternating"
            ? (__VU - 1) % choices
            : Math.floor(Math.random() * choices)

        socket.setTimeout(() => {
          if (socketClosed) {
            return
          }
          state.sentAt.set(key, Date.now())
          sent.add(1)
          socket.send(
            encodeEvent("player:selectedAnswer", {
              gameId: opts.gameId,
              data: { answerKeys: [choice] },
            }),
          )

          if (opts.duplicate) {
            socket.setTimeout(() => {
              if (socketClosed) {
                return
              }
              duplicates.add(1)
              sent.add(1)
              socket.send(
                encodeEvent("player:selectedAnswer", {
                  gameId: opts.gameId,
                  data: { answerKeys: [choice] },
                }),
              )
            }, 300)
          }
        }, answerDelay(payload.data?.time))
      } else if (
        payload?.name === "WAIT" &&
        payload.data?.text === "game:waitingForAnswers" &&
        state.sentAt.has(state.questionKey)
      ) {
        recordAccepted(state.questionKey, now)
      } else if (payload?.name === "FINISHED" || payload?.name === "SUMMARY") {
        finished = true
        socket.close()
      }
    }

    socket.on("message", (raw) => {
      const packet = parseEnginePacket(String(raw))
      const pong = pongFor(packet)

      if (pong) {
        socket.send(pong)
      }

      if (packet.kind === "open") {
        socket.send(encodeConnect({ token: opts.token }))
        return
      }

      if (packet.kind !== "message") {
        return
      }

      if (packet.packet.type === "0") {
        opened = true

        if (opts.reconnect) {
          socket.send(encodeEvent("player:reconnect", { gameId: opts.gameId }))
        } else if (opts.ticket) {
          socket.send(encodeEvent("player:login", { ticket: opts.ticket }))
        }

        return
      }

      if (packet.packet.type !== "2" || !Array.isArray(packet.packet.data)) {
        return
      }

      const [event, payload] = packet.packet.data
      const now = Date.now()

      if (event === "game:cooldown") {
        if (lastTick) {
          tickJitter.add(Math.abs(now - lastTick - 1000))
        }
        lastTick = now
      } else if (event === "game:startCooldown") {
        lastTick = now
      } else if (event === "game:status") {
        // First tick comes 1 s after SELECT_ANSWER; other statuses stop the countdown.
        lastTick = payload?.name === "SELECT_ANSWER" ? now : 0
      }

      if (
        BCAST_LOG &&
        event === "game:status" &&
        BCAST_EVENTS.has(payload?.name)
      ) {
        console.log(`BCAST ${payload.name} ${state.questionKey} ${now}`)
      }

      if (event === "game:reset") {
        reset = true
        console.error(`reset ${payload}`)
        socket.close()
        return
      }

      if (event === "player:successReconnect") {
        reconnected = true
        opts.onReconnected?.()
        if (payload?.currentQuestion?.current) {
          state.questionKey = payload.currentQuestion.current
          state.totalQuestions =
            payload.currentQuestion.total || state.totalQuestions
        }
        if (
          payload?.acceptedAnswer &&
          state.sentAt.has(state.questionKey) &&
          !state.acknowledged.has(state.questionKey)
        ) {
          recordAccepted(state.questionKey, now)
        } else if (
          !payload?.acceptedAnswer &&
          payload?.status?.name === "SELECT_ANSWER"
        ) {
          // The previous send did not reach the database; retry this open round.
          state.answered.delete(state.questionKey)
        }
        if (payload?.status?.name !== "WAIT") {
          handleStatus(payload?.status, now)
        }
      }

      if (event === "game:updateQuestion" && payload?.current) {
        state.questionKey = payload.current
        state.totalQuestions = payload.total || state.totalQuestions
      }

      if (event === "game:status") {
        handleStatus(payload, now)
      }
    })

    socket.on("error", (err) => {
      console.error(`ws ${err.error()}`)
    })
    socket.on("close", () => {
      socketClosed = true
    })

    socket.setTimeout(
      () => socket.close(),
      Math.max(1, opts.deadline - Date.now()),
    )
  })

  const connected = response?.status === 101 && opened
  return { connected, reconnected, shouldReconnect, finished, reset }
}

export default function play() {
  if (!BASE || CODES.length === 0) {
    noteFailure("Cần BASE_URL và INVITE_CODES")
    sleep(1)
    return
  }

  const inviteCode = CODES[(__VU - 1) % CODES.length]
  const session = postJson("/api/auth/session", {}, null, "session")

  if (!check(session, { "session 200": (res) => res.status === 200 })) {
    noteFailure(`session ${session.status} ${session.body}`)
    return
  }

  const auth = session.json()
  const started = Date.now()
  const join = postJson(
    "/api/games/join",
    { inviteCode, username: `p${__VU}` },
    auth.token,
    "join",
  )
  joinMs.add(Date.now() - started)

  if (!check(join, { "join 200": (res) => res.status === 200 })) {
    noteFailure(`join ${join.status} ${join.body}`)
    return
  }

  const seat = join.json()
  const wantReconnect = SCENARIO === "reconnect" && __VU % RECONNECT_EVERY === 0
  const deadline = Date.now() + SOCKET_MS
  const state = {
    answered: new Set(),
    acknowledged: new Set(),
    sentAt: new Map(),
    questionKey: 0,
    totalQuestions: 0,
  }
  let current = runSocket(
    {
      token: auth.token,
      ticket: seat.ticket,
      gameId: seat.gameId,
      duplicate: SCENARIO === "duplicate",
      stopAfterFirstAnswer: wantReconnect,
      deadline,
    },
    state,
  )

  if (!current.connected) {
    noteFailure(`socket không vào phòng ${inviteCode}`)
    return
  }

  let attempts = 0
  while (
    !current.finished &&
    !current.reset &&
    Date.now() < deadline &&
    attempts < MAX_RECONNECT_ATTEMPTS
  ) {
    attempts += 1
    const disconnectedAt = Date.now()
    sleep(Math.min(2, attempts * 0.5))
    const refreshed = postJson(
      "/api/auth/session",
      { token: auth.token },
      null,
      "refresh",
    )
    const token = refreshed.status === 200 ? refreshed.json().token : auth.token
    current = runSocket(
      {
        token,
        gameId: seat.gameId,
        reconnect: true,
        deadline,
        onReconnected() {
          reconnectMs.add(Date.now() - disconnectedAt)
        },
      },
      state,
    )
  }

  const complete =
    current.finished &&
    (state.totalQuestions === 0 ||
      state.acknowledged.size >= state.totalQuestions)
  if (!complete) {
    console.error(
      `ván chưa hoàn tất ${seat.gameId}: ${state.acknowledged.size}/${state.totalQuestions} đáp án, ${attempts} lần nối lại`,
    )
  }
  failures.add(complete ? 0 : 1)
}
