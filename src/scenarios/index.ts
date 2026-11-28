/**
 * Predefined, deterministic AXI4 scenarios (spec section 16).
 * Every scenario except "errors" is protocol compliant.
 */
import { DEFAULT_BUS } from '../protocol/types'
import { rng } from '../sim/ready'
import type { MasterConfig, ReadReq, Scenario, SlaveConfig, WriteReq } from '../sim/scenario'

const slave = (o: Partial<SlaveConfig> = {}): SlaveConfig => ({
  awready: { mode: 'always' }, wready: { mode: 'always' }, arready: { mode: 'always' },
  bLatency: 1, rLatency: 2, respOrder: 'oldest', ...o,
})
const master = (o: Partial<MasterConfig> = {}): MasterConfig => ({
  writes: [], reads: [], bready: { mode: 'always' }, rready: { mode: 'always' },
  maxOutstandingWrites: 8, maxOutstandingReads: 8, ...o,
})
const W = (id: number, addr: number, len: number, issueAt: number, o: Partial<WriteReq> = {}): WriteReq =>
  ({ id, addr, len, size: 2, burst: 'INCR', issueAt, ...o })
const R = (id: number, addr: number, len: number, issueAt: number, o: Partial<ReadReq> = {}): ReadReq =>
  ({ id, addr, len, size: 2, burst: 'INCR', issueAt, ...o })

const base = { bus: DEFAULT_BUS, resetCycles: 2, seed: 7 }

function randomTraffic(): Scenario {
  const r = rng(2026)
  const writes: WriteReq[] = []
  const reads: ReadReq[] = []
  for (let k = 0; k < 10; k++) {
    writes.push(W(Math.floor(r() * 4), 0x4000 + k * 0x100, Math.floor(r() * 4), 2 + k * 4))
    reads.push(R(Math.floor(r() * 4), 0x8000 + k * 0x100, Math.floor(r() * 4), 3 + k * 4))
  }
  return {
    ...base, key: 'random', title: '13. Lưu lượng ngẫu nhiên (seed cố định)',
    description: '10 lần ghi và 10 lần đọc, ID ngẫu nhiên 0..3, READY ngẫu nhiên. Cùng seed thì luôn ra cùng một kết quả.',
    cycles: 160, seed: 2026,
    master: master({ writes, reads, bready: { mode: 'random', p: 0.7 }, rready: { mode: 'random', p: 0.7 }, maxOutstandingWrites: 4, maxOutstandingReads: 4 }),
    slave: slave({
      awready: { mode: 'random', p: 0.6 }, wready: { mode: 'random', p: 0.6 }, arready: { mode: 'random', p: 0.6 },
      bLatency: [1, 4, 2, 6], rLatency: [2, 7, 3, 5], respOrder: 'random',
    }),
  }
}

export const SCENARIOS: Scenario[] = [
  {
    ...base, key: 'basic-write', title: '1. Ghi cơ bản (AW → W → B)', cycles: 16,
    description: 'Một lần ghi INCR 4 beat × 4 byte vào 0x1000. Thấy lần lượt handshake AW, bốn beat W (beat cuối có WLAST), rồi phản hồi B.',
    master: master({ writes: [W(0, 0x1000, 3, 2)] }),
    slave: slave({ bLatency: 2 }),
  },
  {
    ...base, key: 'basic-read', title: '2. Đọc cơ bản (AR → R)', cycles: 16,
    description: 'Một lần đọc INCR 4 beat từ 0x1000. Slave mất 3 chu kỳ mới trả beat đầu tiên; beat cuối có RLAST.',
    master: master({ reads: [R(0, 0x1000, 3, 2)] }),
    slave: slave({ rLatency: 3 }),
  },
  {
    ...base, key: 'single-beat', title: '3. Ghi một beat (AWLEN = 0)', cycles: 12,
    description: 'AWLEN = 0 nghĩa là đúng 1 beat, nên beat duy nhất phải mang WLAST = 1.',
    master: master({ writes: [W(1, 0x1010, 0, 2)] }),
    slave: slave(),
  },
  {
    ...base, key: 'incr', title: '4. Burst INCR: ghi rồi đọc lại', cycles: 36,
    description: 'Ghi 8 beat vào 0x2000 (địa chỉ tăng 4 byte mỗi beat), sau đó đọc lại. Scoreboard so dữ liệu đọc với dữ liệu đã ghi.',
    master: master({ writes: [W(2, 0x2000, 7, 2)], reads: [R(2, 0x2000, 7, 16)] }),
    slave: slave({ bLatency: 2, rLatency: 3 }),
  },
  {
    ...base, key: 'fixed', title: '5. Burst FIXED (kiểu FIFO)', cycles: 28,
    description: 'Mọi beat dùng chung một địa chỉ 0x3000, giống ghi vào cổng FIFO. Đọc lại chỉ thấy giá trị của beat ghi cuối cùng.',
    master: master({ writes: [W(0, 0x3000, 3, 2, { burst: 'FIXED' })], reads: [R(0, 0x3000, 3, 14, { burst: 'FIXED' })] }),
    slave: slave({ rLatency: 2 }),
  },
  {
    ...base, key: 'wrap', title: '6. Burst WRAP (quay vòng)', cycles: 28,
    description: 'WRAP 4 beat × 4 byte bắt đầu ở 0x1008: địa chỉ là 0x1008, 0x100C rồi quay về 0x1000, 0x1004 (biên 16 byte). Kiểu cache line fill.',
    master: master({ writes: [W(0, 0x1000, 3, 2)], reads: [R(0, 0x1008, 3, 12, { burst: 'WRAP' })] }),
    slave: slave({ rLatency: 2 }),
  },
  {
    ...base, key: 'aw-w', title: '7. AW và W độc lập', cycles: 26,
    description: 'Lần ghi T0: AW được nhận ngay, W tới 3 chu kỳ sau. Lần ghi tiếp theo: W chạy trước khi AW được nhận (AWREADY bị chậm). Cả hai đều hợp lệ trong AXI4.',
    master: master({ writes: [W(0, 0x1000, 1, 2, { wDelay: 3 }), W(1, 0x1100, 1, 9, { wBeforeAw: true })] }),
    // AWREADY: high at cycle 2 (T0 accepted at once), low 3..12 (T1 waits), then high.
    slave: slave({ awready: { mode: 'pattern', bits: '001' + '0'.repeat(10) + '1'.repeat(27) }, bLatency: 1 }),
  },
  {
    ...base, key: 'backpressure', title: '8. Backpressure (READY = 0)', cycles: 32,
    description: 'Slave giữ AWREADY thấp 3 chu kỳ, WREADY chỉ lên 1/3 thời gian, master chậm BREADY. Bên gửi phải giữ VALID và dữ liệu không đổi cho tới khi có handshake.',
    master: master({ writes: [W(0, 0x1000, 3, 2)], bready: { mode: 'delay', cycles: 2 } }),
    slave: slave({ awready: { mode: 'delay', cycles: 3 }, wready: { mode: 'periodic', period: 3, on: 1 }, bLatency: 1 }),
  },
  {
    ...base, key: 'out-reads', title: '9. Nhiều lần đọc outstanding', cycles: 36,
    description: 'Gửi liền 4 yêu cầu đọc với 4 ID khác nhau, chưa chờ dữ liệu. Độ trễ mỗi yêu cầu khác nhau nên dữ liệu về khác thứ tự gửi, được phép vì khác ID.',
    master: master({ reads: [R(0, 0x1000, 1, 2), R(1, 0x1100, 1, 2), R(2, 0x1200, 1, 2), R(3, 0x1300, 1, 2)] }),
    slave: slave({ rLatency: [9, 2, 5, 1] }),
  },
  {
    ...base, key: 'out-writes', title: '10. Nhiều lần ghi outstanding', cycles: 36,
    description: '4 lần ghi với 4 ID khác nhau được gửi liên tiếp. Phản hồi B về khác thứ tự vì độ trễ của slave khác nhau.',
    master: master({ writes: [W(0, 0x1000, 1, 2), W(1, 0x1100, 1, 2), W(2, 0x1200, 1, 2), W(3, 0x1300, 1, 2)] }),
    slave: slave({ bLatency: [9, 1, 4, 2] }),
  },
  {
    ...base, key: 'same-id', title: '11. Tám lần ghi cùng AWID = 3', cycles: 56,
    description: '8 lần ghi cùng ID. AXI ID không đủ để phân biệt, nên monitor dùng handle T0..T7. Dù slave chọn ngẫu nhiên, các phản hồi cùng ID vẫn phải về đúng thứ tự.',
    master: master({ writes: Array.from({ length: 8 }, (_, k) => W(3, 0x1000 * (k + 1), 1, 2)) }),
    slave: slave({ bLatency: [4, 1, 6, 2], respOrder: 'random', wready: { mode: 'periodic', period: 4, on: 3 } }),
  },
  {
    ...base, key: 'concurrent', title: '12. Đọc và ghi song song', cycles: 40,
    description: 'Ba lần ghi và ba lần đọc chạy cùng lúc trên các kênh riêng. Một lần đọc vào vùng không có thiết bị nên nhận RRESP = DECERR.',
    master: master({
      writes: [W(0, 0x1000, 3, 2), W(1, 0x1100, 3, 4), W(2, 0x1200, 3, 6)],
      reads: [R(4, 0x2000, 3, 2), R(5, 0xF000, 1, 4), R(6, 0x2100, 3, 6)],
    }),
    slave: slave({ bLatency: 2, rLatency: [3, 1, 2], decodeErrors: [[0xf000, 0x10000]], wready: { mode: 'periodic', period: 3, on: 2 } }),
  },
  randomTraffic(),
  {
    ...base, key: 'errors', title: '14. Cố ý gây lỗi (checker)', cycles: 44,
    description: 'Bật lỗi có chủ đích: đổi AWADDR khi đang bị chặn, WLAST lên sớm, thiếu RLAST, WRAP 3 beat (không hợp lệ) và burst vượt biên 4KB. Checker phải bắt được từng lỗi.',
    master: master({
      writes: [W(0, 0x1000, 1, 2), W(1, 0x1100, 3, 8), W(2, 0x0ff8, 3, 20)],
      reads: [R(0, 0x2000, 1, 3), R(1, 0x2008, 2, 10, { burst: 'WRAP' })],
    }),
    slave: slave({ awready: { mode: 'delay', cycles: 2 } }),
    inject: { awPayloadChange: 0, earlyWlast: 1, missingRlast: 0 },
  },
]
