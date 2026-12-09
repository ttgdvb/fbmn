# Nhật ký sửa lỗi (Agent Error & Fix Log)

## Lượt 1: Di chuyển sang Firebase & Chuyển đổi RDBMS/D1 sang NoSQL Firestore
- **Mô tả lỗi ban đầu**: Dự án chạy trên Cloudflare D1/R2/SQLite và dùng Drizzle ORM, dẫn đến lỗi trên Vercel khi gọi `/api/hub` vì thiếu lớp kết nối phù hợp.
- **Nguyên nhân**: Toàn bộ codebase phụ thuộc vào SQL queries, D1 binding và SQLite (`node:sqlite`).
- **Giải pháp**: 
  - Thay thế hoàn toàn bằng `firebase-admin/firestore` và `firebase-admin/storage`.
  - Tách lớp hạ tầng Firebase tại `lib/firebase/` (admin, config, storage, bootstrap, collections).
  - Viết lại toàn bộ repository dùng `runTransaction`, `batch`, `WriteBatch` và sentinel document `usernames/{username}` cho tính duy nhất.

## Lượt 2: Lỗi 500 khi gọi `/api/hub` do cấu hình Firebase Admin SDK thiếu chứng thực (Credential)
- **Mô tả lỗi**: Khi truy cập ứng dụng trên web, `/api/hub` trả về HTTP 500 với log `[hub_error] Error: Could not load the default credentials`.
- **Nguyên nhân**: 
  - `firebase-admin` khởi tạo bằng `applicationDefault()` nhưng môi trường preview/local container chưa có Google Cloud Application Default Credentials (ADC) hoặc service account key chưa được cấu hình tường minh trên server.
  - Lệnh truy vấn Firestore đầu tiên (`workspace/main`) quăng lỗi trực tiếp từ SDK mà chưa được bắt bọc sang `HubError` mã 503.
- **Giải pháp**:
  - Cập nhật `lib/firebase/config.ts` để tự động đọc `firebase-applet-config.json` làm fallback cho `projectId`, `storageBucket`, và `firestoreDatabaseId`.
  - Tách biệt kiểm tra cấu hình dự án với xác thực chứng thực, đảm bảo trả về HTTP 503 kèm thông báo cấu hình dễ hiểu khi thiếu chứng thực thay vì HTTP 500.
  - Kiểm tra toàn bộ 68/68 test pass thành công (`node --test tests/*.test.mjs`) và `npx next build` tạo routes-manifest.json chuẩn Next.js App Router trên Vercel runtime Node.js.

