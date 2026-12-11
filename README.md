# Codex Accounts

Extension VS Code để lưu tối đa **5 tài khoản ChatGPT**, chuyển nhanh tài khoản dùng với **Codex**, và xem usage/quota của từng tài khoản trong sidebar.

## Cài và dùng

1. Cài extension **Codex** chính thức của OpenAI trong VS Code.
2. Mở Command Palette → **Extensions: Install from VSIX…** → chọn `codex-account-deck-0.1.1.vsix` trong thư mục dự án.
3. Mở biểu tượng **Codex Accounts** trên thanh bên.
4. Bấm **Lưu tài khoản Codex hiện tại**, hoặc **Thêm tài khoản** để đăng nhập một tài khoản khác. Lặp lại đến tối đa 5 tài khoản.
5. Bấm **Dùng & tải lại** ở tài khoản cần dùng. Extension cập nhật phiên Codex và tải lại cửa sổ VS Code.

**“Lưu tài khoản hiện tại”** nghĩa là ghi nhớ phiên ChatGPT mà bạn đã đăng nhập trong Codex, để có thể chọn lại khi chuyển tài khoản. Bạn không phải nhập email hay mật khẩu ở bước này.

Nếu dùng Command Palette, chạy **Codex Accounts: Lưu tài khoản Codex hiện tại** để thêm tài khoản đang đăng nhập, hoặc **Codex Accounts: Thêm tài khoản** để đăng nhập một tài khoản khác. Lệnh **Chuyển tài khoản** luôn có các lựa chọn thêm tài khoản; khi chưa có tài khoản, extension sẽ hướng dẫn thêm tài khoản đầu tiên thay vì hiện danh sách trống.

Bạn cần đăng nhập qua trình duyệt **một lần cho mỗi tài khoản**. Sau đó, việc chuyển dùng lại phiên đã lưu. Nếu phiên bị thu hồi, hết hiệu lực hoặc máy chủ yêu cầu xác thực lại, bấm **Đăng nhập lại**. Không lưu mật khẩu.

Nếu trình duyệt đang đăng nhập sẵn một tài khoản, hãy chọn đúng tài khoản trên trang đăng nhập OpenAI. Nếu muốn thêm người dùng khác mà trang tự đăng nhập tài khoản cũ, đổi tài khoản trên trang đó trước. Chọn đúng workspace nếu một tài khoản thuộc nhiều workspace.

## Usage và quota

- Tự lấy số liệu mỗi **30 giây**, chỉnh được từ 15 đến 3.600 giây; có nút cập nhật thủ công.
- Hiển thị các nhóm quota mà máy chủ trả về: phần trăm **đã dùng**, thời lượng chu kỳ, thời điểm reset, credits nếu có.
- Đọc tổng token và mức token/ngày cao nhất qua `account/usage/read` nếu bản Codex và máy chủ hỗ trợ.
- Giữ thời điểm cập nhật và gắn nhãn **Dữ liệu cũ** khi mất kết nối hoặc phiên không hợp lệ. Dữ liệu chưa có không được hiển thị thành 0%.
- Đây là cập nhật gần thời gian thực bằng polling, phụ thuộc độ trễ dữ liệu của OpenAI. Không phải toàn bộ hạn mức chat trên chatgpt.com, và không phải bảng chi phí OpenAI API.

## Điều kiện chuyển tài khoản

Bản 0.1 hỗ trợ **phiên ChatGPT dạng file** của Codex, mặc định là `~/.codex/auth.json` (hoặc thư mục `CODEX_HOME`). Nếu bạn đã cấu hình keyring/auto/ephemeral, chuyển tài khoản sẽ báo chưa hỗ trợ. Kiểm tra cấu hình của bạn trước khi chọn lưu bằng file:

```toml
# Đặt ở cấp gốc của ~/.codex/config.toml, trước các [section].
cli_auth_credentials_store = "file"
```

Extension không tự sửa `config.toml`. Cấu hình bắt buộc từ tổ chức có thể ngăn đăng nhập hoặc chuyển workspace; hãy giữ các yêu cầu đó. API-key-only, gateway/provider tùy chỉnh, và Codex chạy bên WSL từ cửa sổ VS Code Windows chưa nằm trong phạm vi hỗ trợ của bản này. `codexHome` chỉ chọn tệp mà extension cập nhật; nó không thay đổi `CODEX_HOME` của Codex chính thức, nên hai bên phải trỏ cùng thư mục.

Codex không công bố lệnh VS Code để extension khác thay tài khoản ngay trong tiến trình của nó. Vì vậy, việc đổi phiên cần **tải lại cửa sổ**. Hãy chờ tác vụ Codex hiện tại hoàn tất trước khi chuyển. Các cửa sổ Codex dùng chung `CODEX_HOME` có thể cùng chịu ảnh hưởng; tải lại chúng khi cần. Nhãn **Đang chọn** biểu thị tài khoản trong tệp phiên, không xác nhận tài khoản trong một tiến trình Codex khác vẫn đang chạy.

Phiên trước lần chuyển gần nhất được lưu để khôi phục qua Command Palette → **Codex Accounts: Khôi phục phiên trước lần chuyển gần nhất**.

## Cài đặt

| Cài đặt | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `codexAccounts.autoRefresh` | `true` | Tự lấy usage/quota |
| `codexAccounts.pollIntervalSeconds` | `30` | Chu kỳ lấy số liệu |
| `codexAccounts.reloadAfterSwitch` | `true` | Tải lại VS Code sau khi chuyển |
| `codexAccounts.codexExecutable` | trống | Tự tìm binary từ extension `openai.chatgpt`; có thể đặt đường dẫn tuyệt đối |
| `codexAccounts.codexHome` | trống | Dùng `CODEX_HOME` hoặc `~/.codex`; phải trùng với Codex đang sử dụng |

## Cách lưu phiên

Danh sách tài khoản cùng tokens được lưu bằng **VS Code SecretStorage**, không đưa vào workspace, settings hay webview. Khi lấy quota cho tài khoản không hoạt động, extension tạo một `CODEX_HOME` tạm trong thư mục dữ liệu riêng, để Codex tự refresh token, lưu phiên mới về SecretStorage rồi xóa thư mục tạm. Tài khoản đang chọn dùng cache hiện hành của Codex để tránh refresh trên bản sao cũ.

Tệp `auth.json` mà Codex sử dụng vẫn là tệp credentials dạng văn bản, theo cơ chế lưu file của Codex. Không chia sẻ tệp này. Nếu SecretStorage bị lỗi khi lưu token đã xoay vòng, thư mục tạm được giữ lại trong thư mục dữ liệu extension để có thể phục hồi; không tải thư mục đó lên báo lỗi. Extension không có telemetry và không gọi các lệnh gửi email/mua credits/tiêu reset credits.

## Phát triển

Yêu cầu Node.js 22+ và npm. Trên Windows dùng `npm.cmd` nếu PowerShell chặn `npm.ps1`.

```powershell
npm.cmd ci
npm.cmd test
npm.cmd run test:protocol
npm.cmd run package
```

Nhấn **F5** để mở Extension Development Host. `test:protocol` thử bắt tay JSON-RPC với binary Codex thật trong một `CODEX_HOME` trống, không đọc phiên đang đăng nhập. Các bài kiểm thử còn lại dùng dữ liệu giả để kiểm tra phân biệt tài khoản/workspace, giới hạn 5 tài khoản, token rotation, lỗi quota, SecretStorage không ghi được, khóa thao tác và việc không lộ token.

Kiểm tra thủ công với tài khoản thật sau khi cài: lưu tài khoản hiện tại → thêm tài khoản thứ hai → đối chiếu quota với Codex → chuyển và xác nhận email trong Codex sau reload → chuyển ngược → thử khôi phục. Chưa thể xác nhận toàn bộ luồng OAuth và quota trực tuyến nếu chưa đăng nhập các tài khoản thật.

## Tài liệu giao thức

- [Codex authentication và kho credentials](https://learn.chatgpt.com/docs/auth)
- [Codex app-server: account/rateLimits/read và account/usage/read](https://learn.chatgpt.com/docs/app-server)
- [VS Code SecretStorage](https://code.visualstudio.com/api/references/vscode-api#SecretStorage)

Đây là extension độc lập, không phải sản phẩm chính thức của OpenAI.
