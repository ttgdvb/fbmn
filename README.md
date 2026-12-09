# Việt Bắc Page Hub

Webapp quản lý kết nối Facebook và quyền Page của tài khoản nội bộ. Admin hiện có được giữ toàn quyền; admin tạo tài khoản nhân viên, giao quyền từng Page, khóa/mở khóa và đặt lại mật khẩu. Có đăng ảnh/video, nháp ảnh, lịch đăng và hộp thư Messenger chữ/ảnh/tệp theo Page được giao, khi kết nối Meta được cấp đủ quyền. Chưa có AI.

## Tài khoản và quyền Page

- Tài khoản admin hiện có giữ `owner=1`; không có API đăng ký nhân viên công khai, tạo thêm admin, khóa hoặc hạ quyền admin.
- Admin tạo nhân viên và giao quyền Page trong một biểu mẫu. Tên đăng nhập được gợi ý từ họ tên tiếng Việt, có thể sửa và được kiểm tra trùng; mật khẩu tạm được tạo ngẫu nhiên 20 ký tự bằng Web Crypto, có thể tạo lại hoặc tự nhập từ 12 đến 128 ký tự.
- `createUser` kiểm tra toàn bộ quyền Page trước khi lưu. Tài khoản, quyền ban đầu và nhật ký được ghi trong cùng một D1 batch; quyền không hợp lệ không tạo ra tài khoản dở dang. Có thể tạo tài khoản chưa được giao Page.
- Sau khi tạo, admin có thể sao chép địa chỉ webapp, tên đăng nhập và mật khẩu tạm để bàn giao qua kênh riêng. Mật khẩu chỉ giữ tạm trong bộ nhớ biểu mẫu, được bỏ khi đóng và không được API trả lại. Nhân viên bắt buộc đổi mật khẩu trước khi nhận dữ liệu Page.
- `viewer` (Xem Page): đọc tên, ID, cơ sở và trạng thái của Page được giao.
- `manager` (Quản lý thông tin): thêm quyền cập nhật cơ sở của Page trong webapp. Không đồng nghĩa có quyền đăng bài hoặc vai trò quản trị trên Facebook.
- `can_publish` và `can_message` là hai quyền độc lập, mặc định bằng 0 cho mọi quyền Page đã có. Admin phải chủ động bật; quyền xem/quản lý cơ sở không tự mở hộp thư hoặc đăng bài.
- Tất cả kiểm tra quyền chạy ở máy chủ. State của nhân viên không chứa danh bạ tài khoản, quyền của người khác, kết nối Facebook, token hoặc thông tin ứng dụng Meta.
- Khóa tài khoản và đặt lại mật khẩu xóa mọi phiên của nhân viên. Đổi mật khẩu cá nhân cũng kết thúc các phiên khác. Quyền Page được truy vấn lại ở mỗi yêu cầu; thu hồi hoặc hạ quyền áp dụng ngay cho hành động kế tiếp.
- Đặt lại mật khẩu buộc nhân viên đổi mật khẩu tạm. Admin không xem lại mật khẩu đã tạo hoặc mật khẩu nhân viên đã đổi.
- Nhật ký ghi các thay đổi tài khoản, phân quyền và cơ sở; không ghi mật khẩu hoặc token.
- Admin có thể sửa họ tên/tên đăng nhập của nhân sự. Kiểm tra định dạng, trùng tên và biểu mẫu cũ trước khi lưu; đổi tên đăng nhập sẽ kết thúc mọi phiên của tài khoản, mật khẩu và quyền Page vẫn giữ. Đổi họ tên giữ phiên đang dùng. Nhật ký lưu thông tin trước/sau, không sửa tên trong nhật ký lịch sử.
- **Xóa tài khoản** là xóa mềm: đặt `deleted_at`, khóa tài khoản, xóa phiên và thu hồi mọi quyền Page trong cùng D1 batch. Giữ bản ghi nhân sự, bài/lịch đã giao cho Meta, nháp và lịch sử thao tác; không gọi API Facebook để xóa nội dung. Tài khoản đã xóa không thể đăng nhập, sửa, mở khóa, đặt lại mật khẩu hoặc nhận Page cho tới khi được khôi phục.
- Mục **Đã xóa** chỉ dành cho admin, có thể khôi phục tài khoản với cùng ID và tên đăng nhập. Khôi phục giữ trạng thái khóa, không trả lại phiên hoặc quyền Page cũ và buộc đổi mật khẩu ở lần đăng nhập sau khi admin chủ động mở khóa. Tên đăng nhập của tài khoản đã xóa vẫn được giữ để tránh cấp nhầm cho người khác. Admin gốc được bảo vệ khỏi sửa/xóa/khôi phục trong quản lý nhân sự.
- Đăng nhập và xác thực mật khẩu được giới hạn theo tài khoản/IP; cookie HttpOnly, SameSite=Lax và Secure khi dùng HTTPS.

## Quyền mở website và quyền dữ liệu

Quyền truy cập của nơi lưu trữ và đăng nhập nội bộ là hai lớp độc lập. Chủ sở hữu đã chọn cho phép mọi người có đường link mở màn đăng nhập nội bộ. Không cần đăng nhập ChatGPT để vào màn này; quyền dữ liệu vẫn do tài khoản nội bộ và quyền Page quyết định.

Nếu Site giữ riêng cho chủ, nhân viên chưa thể mở website dù đã có tài khoản nội bộ. Có hai cách vận hành: chủ sở hữu chia sẻ Site cho từng email qua phần chia sẻ của nền tảng, hoặc cho phép mọi người mở **màn đăng nhập nội bộ** sau khi đã kiểm tra bảo vệ dữ liệu và được chủ sở hữu đồng ý. Trong cách thứ hai, mọi API dữ liệu và thao tác vẫn kiểm tra phiên nội bộ cùng quyền Page; người chưa đăng nhập chỉ nhận `initialized` và `user: null`.

## Hai vai trò khác nhau

- **Người sử dụng:** đăng nhập webapp → bấm Kết nối Facebook → đăng nhập/cấp quyền trên Facebook → xem danh sách Page → chọn và lưu.
- **Người vận hành/phát triển:** chuẩn bị ứng dụng Meta của hệ thống một lần ở máy chủ, gồm thông tin ứng dụng, địa chỉ chuyển hướng và quyền được Meta cho phép. Cách này tương ứng với việc KiddiHub tự chuẩn bị ứng dụng Meta của họ cho khách hàng sử dụng.

Ứng dụng Meta của nhà cung cấp khác không thể được dùng thay cho ứng dụng của hệ thống này. Việc bỏ biểu mẫu cấu hình không tự tạo kết nối Meta. Khi máy chủ chưa được chuẩn bị, webapp hiển thị **Kết nối Facebook đang chờ kích hoạt**, không tạo danh sách Page giả.

## Đăng bài và Messenger

- Đăng ngay bài chữ hoặc tối đa 10 ảnh JPG/PNG, mỗi ảnh 8 MB và tổng 24 MB. Nhiều ảnh được tải ở chế độ chưa xuất bản, sau đó gắn vào một bài duy nhất; không tạo bài khi tải ảnh giữa chừng bị lỗi.
- Lưu/mở/cập nhật nháp gồm chữ và ảnh. Nội dung mã hóa trong D1; ảnh nằm trong R2 riêng tư, đọc qua API có phiên và quyền đăng trên đúng Page. Nháp dùng chung cho nhân sự có quyền đăng trên Page. Revision chặn ghi đè nháp vừa bị sửa; khóa lệnh chặn hai màn cùng đăng một nháp.
- Hẹn giờ từ 11 phút đến 75 ngày tới theo giờ Việt Nam. Webapp gửi `scheduled_publish_time` trực tiếp cho Meta; không cần mở trình duyệt hoặc automation ChatGPT để tới giờ đăng. Nháp được lưu trước khi gửi lịch. Thời gian tới hạn không được tự coi là bài đã đăng; cần đối chiếu trạng thái trên Facebook. Bản này chưa sửa/hủy lịch trong webapp.
- Messenger đọc/phân trang hội thoại, trả lời chữ tối đa 2.000 ký tự hoặc một JPG/PNG/PDF/DOCX/XLSX/TXT tối đa 8 MB mỗi lượt. Tệp đi thẳng từ máy chủ tới Meta, không lưu thành kho hội thoại hay tệp Messenger của webapp. Chưa hỗ trợ kèm chú thích chữ trong cùng lệnh gửi tệp, video, âm thanh, gọi điện hoặc nhắn chủ động.
- Webhook công khai tại `/api/facebook/webhook` xác minh HMAC-SHA256 bằng App Secret trên đúng raw body; không tin webhook thiếu/sai chữ ký. Chỉ lưu bộ đếm thay đổi và thời điểm theo Page, không lưu tin nhắn/người gửi. Trình duyệt đọc bộ đếm mỗi 3 giây khi tab mở để tải nội dung mới khi có sự kiện; đọc Meta mỗi 30 giây làm dự phòng.
- Admin dùng **Bật đồng bộ nhanh** trên Page cần kết nối. Server kiểm tra callback có sẵn, không ghi đè callback khác, giữ các trường webhook đã đăng ký và thêm các trường Messenger cần dùng. Không đưa verify token hoặc App Secret ra client; không đổi khóa mã hóa. Việc đăng ký thành công chưa chứng minh đã nhận sự kiện thật: UI hiển thị riêng lúc đã nhận sự kiện đầu tiên.
- Server kiểm tra phiên, đổi mật khẩu tạm, quyền tác vụ đúng Page, quyền Meta, token và tác vụ của tài khoản nguồn. PSID lấy từ thành viên hội thoại do Meta trả, không nhận tùy ý từ client.
- Mọi trả lời dùng `messaging_type: RESPONSE` và kiểm tra tin khách gửi trong 24 giờ. Không dùng thẻ để vượt thời hạn.
- Mỗi lệnh có UUID và dấu băm nội dung trong `page_actions`. Timeout hoặc chưa rõ kết quả chặn tự gửi lại. Với nhiều ảnh, tài nguyên ảnh chưa xuất bản có thể còn trên Meta nếu lỗi giữa luồng; không tự thử lại. Giới hạn 10 lệnh/phút/người/Page.
- **Bài viết trên Page** có **Sửa nội dung** (phần chữ, giữ ảnh/video) và **Xóa bài** cho admin cùng nhân sự có `can_publish` trên đúng Page. Server đọc lại tác giả/Page của bài trước khi gửi; sửa từ nội dung cũ bị chặn nếu bài vừa thay đổi. Dùng POST/DELETE đúng Graph node, có UUID/dấu băm/nhật ký và không lặp lệnh chưa rõ kết quả. UI xác nhận đúng Page/nội dung trước khi xóa; webapp không có hoàn tác. Meta có thể chỉ cho sửa bài do cùng ứng dụng tạo, hoặc từ chối theo loại bài/quyền; UI hướng dẫn mở Facebook nếu bị giới hạn. Không hỗ trợ thay ảnh/video hoặc quản lý bình luận trong lần bổ sung này.
- Messenger hiển thị số tin chưa đọc trên menu, tổng các Page được giao, Page đang chọn và từng hội thoại khi Meta trả số. `/api/inbox-unread` chỉ liệt kê Page có `can_message` theo phiên hiện tại, không lấy quyền Page từ client. Cộng đầy đủ các trang `Conversation.unread_count` (tối đa 500 hội thoại), không trộn với bộ đếm cấp Page có thể khác ý nghĩa, chặn dữ liệu thiếu/đứt trang thay vì coi là 0. Danh sách hội thoại vẫn đọc được nếu Meta không hỗ trợ trường unread.
- Bộ đếm chưa đọc dùng cache D1 theo Page trong 30 giây, khóa chống nhiều phiên cùng tải; webhook đổi revision làm mất hiệu lực cache. Trình duyệt hỏi mỗi 10 giây khi tab đang hiện. Chưa lấy được số thì hiện dấu hỏi hoặc tổng một phần, không dựng số 0. Chỉ lưu bộ đếm/thời điểm/lỗi an toàn, không lưu nội dung tin nhắn hoặc danh tính khách. Bộ đếm theo hộp thư Facebook; mở hội thoại trong Page Hub không tự gửi `mark_seen` hoặc thay trạng thái đọc trên Facebook.

Kết nối cũ chỉ có `pages_show_list,business_management` chưa đủ. Đăng bài cần thêm `pages_read_engagement,pages_manage_posts`; đọc/trả lời Messenger cần `pages_read_engagement,pages_manage_metadata,pages_messaging`. Với Facebook Login for Business phải cập nhật quyền trong cấu hình Meta trước, rồi chủ hệ thống kết nối lại và chấp thuận quyền. `?features=social` yêu cầu cấp lại quyền; khi có `META_CONFIG_ID` thì quyền vẫn do cấu hình đó quyết định. Không đổi App Secret hoặc khóa mã hóa để thực hiện nâng cấp này.

Mức Standard/Advanced Access, chế độ ứng dụng, quyền Page và xét duyệt Meta là các điều kiện ngoài mã nguồn. Đặc biệt hội thoại với người không có vai trò trên ứng dụng có thể cần Advanced Access. Không coi một lần thử mô phỏng API là kiểm chứng đăng/gửi thật.

## Cấu hình dành cho người vận hành

Đặt các giá trị sau bằng trình quản lý cấu hình/bí mật của máy chủ. Không lưu giá trị thật trong Git, mã trình duyệt, báo cáo hoặc hội thoại.

| Tên | Mục đích |
| --- | --- |
| `HUB_ENCRYPTION_KEY` | Khóa ngẫu nhiên 32 byte, viết thành 64 ký tự hexadecimal, bảo vệ token trong D1. Không đổi khóa khi còn dữ liệu cần giải mã. |
| `APP_ORIGIN` | Địa chỉ HTTPS của webapp, không có dấu `/` cuối. |
| `META_APP_ID` | Mã ứng dụng Meta của hệ thống. Đây là mã định danh công khai. |
| `META_APP_SECRET` | Bí mật ứng dụng, chỉ lưu ở máy chủ. |
| `META_GRAPH_VERSION` | Phiên bản Graph API của ứng dụng, dạng `vNN.N`. |
| `META_CONFIG_ID` | Tùy chọn, cấu hình Facebook Login for Business cấp User Access Token. |

Thêm `APP_ORIGIN/api/facebook/callback` vào Valid OAuth Redirect URIs trong ứng dụng Meta. Khi không dùng Configuration ID, hệ thống yêu cầu `pages_show_list,business_management`; khi có Configuration ID, Meta dùng quyền trong cấu hình đó. Người vận hành phải chuẩn bị quyền, chế độ ứng dụng và các bước xét duyệt/xác minh mà Meta yêu cầu cho trường hợp sử dụng thực tế.

Cờ `configured` chỉ xác nhận có đủ cấu hình tại máy chủ, không chứng minh Meta đã chấp thuận ứng dụng hay việc đăng nhập thật đã thành công. Giao diện và API không trả thông tin cấu hình. API `saveConfig` đã được bỏ. Nếu bản v1 từng lưu cấu hình mã hóa trong bảng `settings`, máy chủ vẫn đọc được để bảo toàn kết nối; cấu hình môi trường được ưu tiên. Không có thao tác chỉnh cấu hình đó trên giao diện.

Bản xuất bản cho phép mở màn đăng nhập nội bộ theo lựa chọn của chủ sở hữu. Người chưa đăng nhập không nhận dữ liệu Page hoặc tài khoản. Lần mở đầu, chủ sở hữu tự tạo tài khoản nội bộ sau khi xác thực không gian riêng. Không có mật khẩu mặc định hoặc đăng ký công khai. Nhân viên chỉ được tạo và giao quyền bởi admin. Những lần triển khai sau giữ nguyên phạm vi mở màn đăng nhập đã được chủ sở hữu chọn. Không tạo tài khoản hoặc quyền mẫu trong migration sản xuất.

## Chạy trên máy

1. Dùng Node theo môi trường dự án; chạy `npm ci` nếu thiếu thư viện.
2. Tạo `.dev.vars` không đưa vào Git. Đặt khóa mã hóa riêng cho phát triển. Tham khảo tên biến trong `.env.example`. Có thể để trống thông tin Meta để kiểm tra màn hình chờ kích hoạt.
3. Chạy `npm run build` để có cấu hình Worker.
4. Áp dụng migration cục bộ một lần:

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to .wrangler/state --file drizzle/0000_cuddly_dazzler.sql
```

5. Chạy `npm run dev -- --port 5179 --hostname 127.0.0.1`.
6. Chỉ trong môi trường phát triển, mở `/signin-with-chatgpt?return_to=/` để có danh tính chủ không gian giả lập, rồi tạo tài khoản nội bộ. Đây là hỗ trợ cục bộ của starter; không đưa dữ liệu kiểm thử lên bản thật.

Khai báo D1 `DB` trong `.openai/hosting.json`. Quy trình xuất bản áp dụng migrations; không tạo bảng trong request và không sửa migration đã được áp dụng.

## Luồng kết nối

`/api/facebook/connect` kiểm tra chủ hệ thống, kiểm tra kết nối đã được kích hoạt, tạo state ngẫu nhiên gắn với phiên có thời hạn rồi chuyển sang Facebook.

`/api/facebook/callback` tiêu thụ state một lần, đổi code ở máy chủ, thử lấy token dài hạn, đọc hồ sơ và quyền đã cấp rồi đọc các phần của `/me/accounts`. Token được mã hóa tại máy chủ và không trả về trình duyệt. Chỉ sau khi đọc xong danh sách mới cập nhật Page. Lỗi phân trang không được coi là thành công một phần.

Danh sách hiển thị gồm các Page Facebook thực sự cho ứng dụng truy cập, tùy quyền tài khoản, lựa chọn cấp quyền và cấu hình Meta. Không bảo đảm rằng cứ đăng nhập là có mọi Page. Các quyền nhân sự chỉ áp dụng bên trong webapp, không thay đổi vai trò quản trị trên Facebook.

## Kiểm tra

```sh
npx tsc --noEmit
node --test tests/meta.test.mjs tests/provider-config.test.mjs tests/account-setup.test.mjs tests/social.test.mjs tests/social-extended.test.mjs tests/page-actions.test.mjs tests/worker-social.test.mjs
node tests/local-api.mjs
# Áp dụng tests/local-rbac-fixture.sql vào D1 --local trước khi chạy:
node tests/local-rbac.mjs
node tests/local-social.mjs
node tests/local-drafts.mjs
node tests/local-bulk.mjs
node --test tests/accounts-lifecycle.test.mjs
node tests/local-account-lifecycle.mjs
node --test tests/post-unread.test.mjs
node tests/local-post-unread.mjs
```

Kiểm tra API chỉ chạy trên loopback, dùng tài khoản kiểm thử cục bộ và không gửi request tới Facebook. Mặc định mong đợi hệ thống chưa được kích hoạt. Để kiểm tra chuyển hướng bằng cấu hình máy chủ giả, đặt `HUB_EXPECT_PROVIDER_READY=1` khi chạy kiểm tra, cùng cấu hình Meta giả trong `.dev.vars`. Không dùng thông tin giả ở bản thật.

Các kiểm tra bao phủ phân trang, danh sách rỗng, lỗi quyền/token, mã hóa, mật khẩu, đăng nhập, CSRF, state dùng một lần, cấu hình máy chủ, gợi ý tên đăng nhập, mật khẩu ngẫu nhiên, giao Page ngay lúc tạo và việc không trả bí mật qua API. Chúng chưa thay thế kiểm tra đăng nhập/cấp quyền Meta thật.

`worker-social.test.mjs` chạy transport thật trong runtime Cloudflare bằng Miniflare, chặn toàn bộ kết nối ra ngoài bằng nhà cung cấp giả trong bộ nhớ. Bao phủ POST chữ, ảnh multipart, Messenger và việc không đi theo chuyển hướng. Workers không hỗ trợ `redirect: 'error'`; dùng `manual` và coi phản hồi chuyển hướng của lệnh gửi là chưa xác nhận kết quả. Nhật ký lỗi transport chỉ ghi giai đoạn và loại lỗi, không ghi token hoặc nội dung.

## Dữ liệu

- `workspace`, `users`, `sessions`, `attempts`: chủ không gian, nhân viên, trạng thái hoạt động, yêu cầu đổi mật khẩu và phiên nội bộ.
- `page_access`: một quyền viewer/manager cho mỗi cặp nhân viên–Page.
- `audit_log`: nhật ký thay đổi tài khoản, quyền và thông tin cơ sở.
- `post_drafts`: nháp/bản đã gửi lịch, nội dung mã hóa, metadata ảnh R2 và revision.
- `page_signals`: bộ đếm thay đổi, thời điểm và trạng thái đăng ký sự kiện theo Page.
- `page_actions`: mã lệnh đăng/gửi, người/Page thực hiện, dấu băm, trạng thái và mã xác nhận; không chứa nội dung hoặc token.
- `settings`: cấu hình mã hóa từ v1, chỉ giữ để tương thích.
- `connections`: tài khoản Facebook nguồn, token mã hóa, hạn và trạng thái.
- `pages`: Page ID, tên, tác vụ được cấp, token mã hóa nếu có, lựa chọn quản lý và cơ sở.
- `oauth`: state băm theo phiên, có thời hạn.

Migrations `0000` và `0001` được giữ nguyên. Migration `0002_remarkable_sumo` chỉ thêm bảng lệnh gửi và hai cột quyền mặc định 0; không tạo nhân sự thật hoặc đổi dữ liệu Page/kết nối đã có.

[Tài liệu Facebook API của Meta](https://www.postman.com/meta/facebook/documentation/r56bjfd/facebook-api?entity=request-23987686-a9ea20fe-d410-4804-8bbe-5cc5985e9443).

Migration `0003_sleepy_scorpion` chỉ thêm `post_drafts` và `page_signals`, không cập nhật tài khoản, Page hoặc quyền hiện có. Khai báo R2 `BUCKET` trong `.openai/hosting.json`; giữ nguyên D1 `DB` và mọi bí mật máy chủ.

## Đăng video lên Page

Mục Đăng bài có hai chế độ Chữ & ảnh và Video. Video hỗ trợ một MP4/MOV tối đa 512 MB, tiêu đề tùy chọn, mô tả và hẹn giờ. Có xem trước và xác nhận đúng Page trước khi tải.

`/api/page-videos` kiểm tra phiên, yêu cầu đổi mật khẩu tạm, Origin và quyền can_publish trên đúng Page ở mỗi bước. Máy chủ dùng phiên tải video của Meta, chuyển từng phần theo start_offset/end_offset tới cố định graph-video.facebook.com, rồi gửi finish sau khi đủ byte. Mỗi phần tối đa 16 MB để giới hạn bộ nhớ Worker. Không đưa token hoặc phiên tải Meta ra trình duyệt. Không đọc URL video do người dùng cung cấp.

`video_uploads` lưu metadata và phiên tải đã mã hóa trong D1, gắn người/Page cùng khóa chống lặp trong page_actions. Không lưu toàn bộ tệp video vào D1/R2. Bảng mới được thêm bằng migration 0004_little_silk_fever; giữ nguyên migrations trước, tài khoản, Page, webhook và quyền đã có.

Sau finish thành công, UI báo Facebook đang xử lý, chưa coi là bài đã xuất bản. Có kiểm tra trạng thái Video node và đường dẫn Facebook. Lệnh finish chưa rõ kết quả không được tự lặp; người vận hành kiểm tra Facebook trước khi tạo lượt mới. Lỗi tải phần trước finish chưa tạo lệnh xuất bản; video chưa xuất bản có thể còn trên Meta. Video chưa hỗ trợ lưu nháp hoặc tiếp tục phiên sau khi đóng trang; cần giữ màn hình trong khi tải. Một bài dùng ảnh hoặc video trong chế độ riêng.

Kiểm tra bổ sung: `node --test tests/video.test.mjs tests/worker-video.test.mjs` chạy SQLite thật và runtime Cloudflare với Meta giả lập; `node tests/local-video.mjs` chỉ chạy loopback, kiểm tra xác thực và quyền Page. Không coi các kiểm tra mô phỏng là đã đăng video thật. Tham khảo giao thức tải và trạng thái xử lý trong [SDK chính thức Meta](https://github.com/facebook/facebook-python-business-sdk/blob/main/facebook_business/video_uploader.py).

## Đăng nhiều Page với nội dung chung

Trong **Đăng bài**, chọn **Đăng nhiều Page**, chọn các Page được giao quyền đăng (tối đa 50), soạn nội dung chung rồi xem lại danh sách Page và xác nhận. Mỗi Page nhận một bài riêng. Giữ nguyên chế độ **Đăng một Page** và hai loại bài: chữ kèm tối đa 10 ảnh JPG/PNG, hoặc một video MP4/MOV tối đa 512 MB. Có lịch đăng chung theo giờ Việt Nam; Meta nhận lịch riêng cho từng Page. Chưa hỗ trợ một bài trộn ảnh và video.

`/api/bulk-posts` kiểm tra phiên, mật khẩu tạm, Origin, quyền sở hữu đợt và quyền `can_publish` trên từng Page. Mọi Page phải hợp lệ trước khi tạo đợt trong một D1 batch; quyền được kiểm tra lại khi gửi từng Page. Thu hồi quyền sẽ ẩn tên/ID/kết quả của Page đó trong đợt của nhân sự; thu hồi hết quyền sẽ chặn đọc và tải tệp của đợt. Nội dung đợt mã hóa trong D1, tệp nằm ở R2 riêng tư; API không trả token, khóa R2 hoặc phiên tải Meta.

Ảnh được tải một lần cho cả đợt; video tải vào R2 từng phần 8 MB, có xác nhận phần đã nhận để tiếp tục. Máy chủ chuyển nguồn chung thành phiên tải Meta riêng cho mỗi Page. Mỗi yêu cầu chỉ thực hiện một bước tải/gửi của một Page. Trình duyệt điều phối tuần tự, vì vậy giữ màn hình trong lúc tải và gửi; đây chưa phải hàng đợi chạy nền. Có thể dừng trước Page tiếp theo, mở lại lịch sử cá nhân và tiếp tục sau khi tệp được lưu đủ. Nếu lượt tải nguồn chưa xong, cần chọn lại đúng các tệp gốc.

Đợt đã xác nhận giữ cố định nội dung, tệp và danh sách Page. Mỗi Page có kết quả và khóa chống lặp riêng. Tiếp tục sẽ bỏ qua Page thành công; **Thử lại Page bị lỗi** chỉ gửi lại các Page có lỗi rõ ràng trong lần xác nhận đó, không gửi các Page đang chờ ngoài danh sách thử lại. Timeout hoặc kết quả chưa rõ được khóa để người dùng kiểm tra Facebook. Khóa xử lý theo Page ngăn hai màn gửi trùng; khóa tải nguồn có mã riêng để một yêu cầu hết hạn không ghi đè yêu cầu mới. Video được Meta nhận để xử lý không được coi là đã xuất bản.

Tệp tạm được xóa khi mọi Page đã nhận thành công; nếu còn Page lỗi/chờ thì giữ tối đa 7 ngày. Quét dữ liệu quá hạn khi tạo đợt mới. Lịch sử vẫn giữ kết quả sau khi tệp hết hạn; cần tạo đợt mới nếu muốn gửi lại sau hạn. Giới hạn 20 đợt chưa hoàn tất trên mỗi tài khoản. Mỗi người chỉ thấy lịch sử của mình; bản này chưa có lịch sử tổng hợp của admin.

Migration `0005_careless_nomad` chỉ thêm `bulk_posts` và `bulk_targets`, giữ nguyên mọi migration trước, tài khoản, kết nối, Page, quyền và webhook hiện có. Kiểm chứng: `node --test tests/bulk.test.mjs` dùng SQLite thật và Meta giả lập để kiểm tra chống trùng, lỗi từng Page, thử lại và tải video; `node tests/local-bulk.mjs` chạy toàn bộ API + D1/R2 trên loopback, bao gồm tải video multipart 9 MB và thu hồi quyền. Không có bài thử được đăng lên Page thật trong kiểm thử này.

Migration `0006_burly_mongu` chỉ thêm cột `users.deleted_at` nullable; mọi tài khoản cũ mặc định chưa xóa. Không đổi Page, quyền, mật khẩu hoặc token khi triển khai. `accounts-lifecycle.test.mjs` kiểm chứng SQL thật về sửa tài khoản, giữ lịch sử, xóa/khôi phục và bảo vệ admin. `local-account-lifecycle.mjs` kiểm chứng HTTP + D1 thật trên loopback, bao gồm mất phiên trên đăng nhập/đăng bài/Messenger, CSRF, khôi phục không tự có quyền và không lộ bí mật. Chỉ thử xóa/khôi phục tài khoản giả trong localhost.

Migration `0007_huge_earthquake` chỉ thêm bảng cache `page_unread_counts`, không thay quyền nhân sự, dữ liệu bài hoặc kết nối. `post-unread.test.mjs` và kiểm thử worker bao phủ sửa/xóa theo đúng Page, nội dung cũ, chống lặp khi timeout, DELETE trong runtime Cloudflare, cache số chưa đọc và phân trang. `local-post-unread.mjs` kiểm tra HTTP thật trên D1 localhost. Tham khảo [Pages API Posts](https://developers.facebook.com/documentation/pages-api/posts). Các phép kiểm tra giả lập không chứng minh một bài thật bất kỳ được Meta cho sửa/xóa.
