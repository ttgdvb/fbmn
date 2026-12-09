# Nhật ký sửa lỗi (Agent Error & Fix Log)

## Lượt 1: Di chuyển sang Firebase & Chuyển đổi RDBMS/D1 sang NoSQL Firestore
- **Mô tả lỗi ban đầu**: Dự án chạy trên Cloudflare D1/R2/SQLite và dùng Drizzle ORM, dẫn đến lỗi 503 trên Vercel khi gọi `/api/hub` vì thiếu lớp kết nối phù hợp.
- **Nguyên nhân**: Toàn bộ codebase phụ thuộc vào SQL queries, D1 binding và SQLite (`node:sqlite`).
- **Giải pháp**: 
  - Thay thế hoàn toàn bằng `firebase-admin/firestore` và `firebase-admin/storage`.
  - Tách lớp hạ tầng Firebase tại `lib/firebase/` (admin, config, storage, bootstrap, collections).
  - Viết lại toàn bộ repository (`accounts.ts`, `core.ts`, `bulk-repository.mjs`, `video-repository.mjs`, `post-drafts.ts`, `page-actions.mjs`, `unread-service.mjs`) dùng `runTransaction`, `batch`, `WriteBatch` và sentinel document `usernames/{username}` cho tính duy nhất.

## Lượt 2: Lỗi 500 khi gọi `/api/hub` do cấu hình Firebase Admin SDK thiếu chứng thực (Credential)
- **Mô tả lỗi**: Khi truy cập ứng dụng trên web, `/api/hub` trả về HTTP 500.
- **Nguyên nhân**: `firebase-admin` khởi tạo bằng `applicationDefault()` nhưng môi trường preview container chưa có Google Cloud Application Default Credentials (ADC) hoặc service account key chưa được cấu hình tường minh trên server, làm `initializeApp()` quăng lỗi khi gọi `getFirestoreDb()`.
- **Giải pháp**:
  - Cập nhật `lib/firebase/config.ts` để tự động đọc `firebase-applet-config.json` làm fallback cho `projectId`, `storageBucket`, và `firestoreDatabaseId`.
  - Hỗ trợ khởi tạo `applicationDefault()` hoặc project-id đơn thuần khi chạy client/server ở môi trường preview/production khi chưa có tệp JSON service account riêng biệt.
