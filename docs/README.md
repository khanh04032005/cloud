# 📚 Documentation

This folder covers the basic setup (config, quizzes, branding) as well as more advanced usage, like running behind a reverse proxy or building your own client.

- **[Báo cáo tổng hợp dự án A–B–C–D (FINAL_REPORT.md)](FINAL_REPORT.md)**: báo cáo hoàn chỉnh phủ đủ 11 chương môn học, kiến trúc, minh chứng AWS Nitro/VPC CNI/FaaS/Kafka, số liệu Elasticity/Failover và chi phí thực Cost Explorer.
- **[Kịch bản Demo bảo vệ đồ án (DEMO_SCRIPT.md)](DEMO_SCRIPT.md)**: trình tự demo trực tiếp 10–12 phút kèm lệnh kiểm tra nhanh và phương án dự phòng.
- [Kế hoạch hoàn thành dự án A–B–C–D](project-execution-plan.md): trạng thái, thứ tự làm, tiêu chí nghiệm thu và checklist cho một người thực hiện cả bốn phần.
- [Chi tiết nghiệm thu streaming B](role-b-execution-plan.md): hướng dẫn metric, ván thử, audit và theo dõi Kafka khi chạy tải.

- [Configuration](configuration.md): environment variables and the `config` folder.
- [Quiz](quiz.md): creating and structuring quizzes via `config/quizz/*.json`.
- [Branding](branding.md): optional custom theming via `config/branding/`.
- [Reverse Proxy](reverse-proxy.md): running Razzia behind Traefik, Nginx, Caddy, or another reverse proxy.
- [WebSocket Protocol](websocket-protocol.md): the player-facing event protocol, for building custom clients (e.g. a physical buzzer).
- [HTTP API](http-api.md): the `/api` surface — sessions, quiz and result CRUD, game creation.
- [Test bất biến database và room](database-test-cases.md): atomicity, deadline, điểm, crash, catalog, lease và reconnect.
- [Bảng schema chi tiết](database-schema-review.md): từng trường, kiểu dữ liệu, NULL, khóa, quan hệ và ràng buộc.
- [Database A–B–D](database-schema.md): schema chung, outbox, Kafka, import/export và audit.
- [Testing](testing.md): running and writing the unit, integration and e2e tests.
- The [Live Quiz week 1–2 handoff](live-quiz-week-1-2.md) covers the game event flow, PostgreSQL migration, and contracts for streaming and split deployment.
- The [week 4 backend handoff](live-quiz-week-4.md) covers answer transactions, the score worker contract, database reconnect and final reports.

- The [week 5 backend handoff](live-quiz-week-5.md) covers fenced room leases, engine recovery, health and metrics.
- The [final Person A handoff](live-quiz-person-a-handoff.md) records the final fixes, report chapters, verification evidence and integration/demo steps.

Back to the [main README](../README.md).
