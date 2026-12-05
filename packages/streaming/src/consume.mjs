import { config } from "./config.mjs"
import { kafka, pool, shutdownOnSignal } from "./runtime.mjs"
import { inc, setGauge, startMetrics } from "./metrics.mjs"

const BATCH_CONCURRENCY = Number(process.env.WORKER_CONCURRENCY ?? 8)
const LAG_POLL_MS = Number(process.env.LAG_POLL_MS ?? 2000)

export async function runWorker(groupId, port, handle) {
  const consumer = kafka.consumer({ groupId, allowAutoTopicCreation: false })
  const admin = kafka.admin()
  const server = startMetrics(Number(process.env.METRICS_PORT ?? port))
  shutdownOnSignal([
    consumer,
    admin,
    pool,
    { end: () => new Promise((resolve) => server.close(resolve)) },
  ])
  await admin.connect()
  await consumer.connect()
  await consumer.subscribe({ topic: config.topic, fromBeginning: true })

  const updateLag = async () => {
    try {
      const latest = await admin.fetchTopicOffsets(config.topic)
      const committed = await admin.fetchOffsets({
        groupId,
        topics: [config.topic],
      })
      const offsets = new Map(
        committed.flatMap(({ partitions }) =>
          partitions.map(({ partition, offset }) => [
            partition,
            Number(offset),
          ]),
        ),
      )
      const lag = latest.reduce((sum, { partition, offset }) => {
        const current = offsets.get(partition)

        return (
          sum +
          Math.max(
            0,
            Number(offset) -
              (current === undefined || current < 0 ? 0 : current),
          )
        )
      }, 0)
      setGauge(`razzia_kafka_consumer_lag{group="${groupId}"}`, lag)
    } catch (error) {
      console.error("Cannot fetch consumer lag", error)
      inc("razzia_kafka_lag_errors_total")
    }
  }
  console.log(`${groupId} worker started; topic=${config.topic}`)
  await consumer.run({
    autoCommit: false,
    eachBatchAutoResolve: false,
    partitionsConsumedConcurrently: 3,
    eachBatch: async (payload) => {
      const { topic, partition, messages } = payload.batch

      if (messages.length === 0) {
        return
      }

      for (let i = 0; i < messages.length; i += BATCH_CONCURRENCY) {
        if (!payload.isRunning() || payload.isStale()) {
          return
        }

        const slice = messages.slice(i, i + BATCH_CONCURRENCY)
        await Promise.all(
          slice.map(async (message) => {
            if (!message.value) {
              throw new Error(
                `Empty Kafka message at ${partition}:${message.offset}`,
              )
            }

            await handle(message.value.toString())
          }),
        )
        const lastInSlice = slice[slice.length - 1]
        payload.resolveOffset(lastInSlice.offset)
        await consumer.commitOffsets([
          {
            topic,
            partition,
            offset: (BigInt(lastInSlice.offset) + 1n).toString(),
          },
        ])
        inc("razzia_kafka_messages_processed_total", slice.length)
        await payload.heartbeat()
      }
    },
  })
  const timer = setInterval(updateLag, LAG_POLL_MS)
  timer.unref()
  void updateLag()
}
