# AXI4 Full Protocol Visualizer

Web 3D tương tác mô phỏng giao thức AMBA AXI4 Full: 1 master, 1 slave, 5 kênh độc lập (AW, W, B, AR, R),
chạy theo từng chu kỳ clock, có waveform, inspector và checker giao thức.

**Chạy online:** https://tienhoaprime.github.io/axi4-visualizer/ (tự deploy mỗi lần push lên `main`, sau khi test đạt).

Nguồn yêu cầu: `docs/chatgpt_axi_spec.txt` (đặc tả do ChatGPT soạn, đã đối chiếu và sửa một chỗ: AxLEN tới 255
chỉ dành cho INCR; FIXED tối đa 16 beat; WRAP chỉ 2/4/8/16 beat).

## Chạy

```bash
npm install
npm run dev      # http://localhost:5173 (hoặc cấu hình "axi4-visualizer" trong .claude/launch.json, cổng 5180)
npm test         # 51 test: lớp giao thức và lời thuyết minh, không cần trình duyệt
npm run build
```

Hai chế độ: **Học** (cảnh 3D, thẻ bài học và lời giải thích từng chu kỳ, sinh tự động từ monitor) và
**Phân tích** (waveform, inspector, nhật ký sự kiện, lỗi checker).

Phím tắt: `Space` chạy/dừng, `←` `→` lùi/tiến 1 chu kỳ. Bấm vào làn kênh, khối Master/Slave, giao dịch,
hoặc waveform để xem chi tiết / nhảy tới chu kỳ đó.

## Kiến trúc

```
scenarios/  dữ liệu kịch bản (master muốn làm gì, slave phản ứng thế nào)
   │
sim/        simulator chu kỳ rời rạc  ──►  CycleSample[]  (nguồn sự thật, bất biến)
   │                                           │
monitor/    monitor thụ động + checker + scoreboard (chỉ đọc tín hiệu, như UVM monitor)
   │                                           │
ui/ scene/  waveform, inspector, cảnh 3D: chỉ ĐỌC kết quả, không sửa trạng thái giao thức
```

- `protocol/` không phụ thuộc React hay Three.js.
- Mỗi chu kỳ có 3 pha: **Drive** (đầu ra tính từ trạng thái đầu chu kỳ), **Sample** (truyền khi VALID && READY
  ở cạnh lên), **Update** (mỗi transfer được áp dụng đúng một lần). Không dùng frame rate của trình duyệt làm clock.
- Toàn bộ mô phỏng chạy một lần cho mỗi kịch bản, UI chỉ là bộ phát lại (tua tới/lui tự do).
- Monitor không đọc trạng thái simulator, nên sau này có thể đưa trace từ VCS/Xcelium (JSONL) vào cùng bộ checker.
- Giao dịch được đánh handle `T0, T1...` do monitor đặt. AXI ID không dùng làm khóa duy nhất.

## Kịch bản có sẵn

1 Ghi cơ bản · 2 Đọc cơ bản · 3 Ghi một beat · 4 INCR ghi rồi đọc lại · 5 FIXED · 6 WRAP · 7 AW/W độc lập ·
8 Backpressure · 9 Đọc outstanding · 10 Ghi outstanding · 11 Tám lần ghi cùng AWID · 12 Đọc/ghi song song + DECERR ·
13 Lưu lượng ngẫu nhiên (seed cố định) · 14 Cố ý gây lỗi.

## Checker kiểm tra

VALID trong reset · VALID bị hạ trước handshake · payload đổi khi đang bị chặn · WLAST/RLAST sai vị trí ·
WSTRB ngoài byte lane · B trước khi nhận đủ AW + W · B/R không khớp yêu cầu nào · WRAP sai độ dài/căn lề ·
FIXED quá 16 beat · AxSIZE lớn hơn bus · vượt biên 4KB · dữ liệu đọc khác dữ liệu đã ghi (scoreboard).

## Giới hạn đã biết (chưa làm)

- Chỉ mô hình các trường lõi: AxADDR, AxID, AxLEN, AxSIZE, AxBURST. Chưa có AxLOCK, AxCACHE, AxPROT, AxQOS,
  AxREGION, xUSER và exclusive access (EXOKAY).
- Slave mẫu không xen kẽ (interleave) beat R giữa các ID khác nhau, dù AXI4 cho phép. Monitor vẫn xử lý được trường hợp đó.
- Chưa có giới hạn outstanding theo từng ID, chưa có interconnect nhiều master/slave.
- Thứ tự phản hồi cùng ID được bảo đảm bởi slave mẫu. Monitor gán phản hồi theo thứ tự nên không tự phát hiện được
  slave trả sai thứ tự cùng ID (cần dữ liệu để phân biệt).
- Scoreboard giả định không có đọc và ghi chồng địa chỉ cùng lúc.
- Chưa có bộ nhập trace JSONL từ testbench SystemVerilog (định dạng dự kiến ở mục 19 của đặc tả).
