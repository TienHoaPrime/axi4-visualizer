/** What to look at in each scenario, shown on the Learn mode lesson cards. */
export const WATCH: Record<string, string> = {
  'basic-write': 'Thứ tự AW → W → B, và B chỉ xuất hiện sau khi beat có WLAST đã được nhận.',
  'basic-read': 'Khoảng lặng giữa handshake AR và beat R đầu tiên: đó là độ trễ đọc của Slave.',
  'single-beat': 'Gói W duy nhất đã có vòng vàng LAST ngay từ beat đầu.',
  incr: 'Mỗi beat W đi tới địa chỉ mới cách nhau 4 byte, và dữ liệu đọc lại khớp đúng dữ liệu đã ghi.',
  fixed: 'Mọi beat dùng chung một địa chỉ, nên khi đọc lại chỉ còn giá trị của beat ghi cuối.',
  wrap: 'Ở beat thứ 3, địa chỉ quay từ 0x100C về 0x1000 thay vì đi tiếp lên 0x1010.',
  'aw-w': 'Ở lần ghi thứ hai, beat W chạy trước AW nên nhãn ghi "beat 1/?": Slave chưa biết burst dài bao nhiêu.',
  backpressure: 'Gói bị chặn đỏ dần theo thời gian chờ, còn địa chỉ và dữ liệu trên gói không đổi.',
  'out-reads': 'Cột ĐỌC trong Slave có nhiều ô cùng lúc, và dữ liệu R về khác thứ tự gửi vì khác ID.',
  'out-writes': 'Các ô GHI đầy dần rồi "thở" chờ B, và B về khác thứ tự gửi.',
  'same-id': 'Tám lần ghi cùng ID 3, nên phản hồi B luôn về đúng thứ tự gửi.',
  concurrent: 'Kênh ghi và kênh đọc chạy cùng lúc, và lần đọc vào vùng trống nhận DECERR.',
  random: 'READY bật tắt ngẫu nhiên nhưng lần chạy nào cũng giống hệt nhờ seed cố định, tiện để tái hiện lỗi.',
  errors: 'Vòng đỏ và mã lỗi xuất hiện đúng kênh, đúng chu kỳ vi phạm.',
}
