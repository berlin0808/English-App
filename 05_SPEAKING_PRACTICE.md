# Thiết kế: Luyện nói (Speak) + Sửa prompt trong Cài đặt

## 0. Quyết định đã chốt
- Prompt sửa được trong **Settings**, lưu trên **Supabase**.
- Có 2 prompt tách riêng: **Speaking Correction** (tab Speak) và **Sentence Practice** (tab Write).
- **Định dạng kết quả JSON khóa trong code.** Người dùng chỉ sửa phần cách chấm.
- Nói **từng câu, tối đa 30 giây**.
- **Tiếng Việt thì gõ, không nói.** Gõ trong ngoặc vuông `[...]` ở bước sửa bản chữ.
- Dùng trên **máy tính (Chrome/Edge)** với Web Speech API.

## 1. Phạm vi

**Có trong đợt này**
- Tab mới **🎤 Speak**: nói từng câu (tối đa 30 giây), app chuyển thành chữ, AI sửa câu.
- Mục **AI Prompts** trong Settings, chứa 2 prompt tách riêng:
  - **Speaking Correction** (prompt mới cho tab Speak)
  - **Sentence Practice** (prompt hiện có của tab ✍️ Write, chuyển từ code ra)
- Prompt lưu trên **Supabase**, nên đăng nhập ở máy nào cũng có.

**Chưa làm (để sau)**
- Nói cả đoạn dài
- Lưu lịch sử các lần nói
- Chủ đề gợi ý
- Whisper (dùng Web Speech API của Chrome/Edge trước)

---

## 2. Tab 🎤 Speak

### Luồng
1. Chọn mức sửa: **Chỉ sửa lỗi** / **Cho tự nhiên hơn** / **Nâng cấp từ vựng**.
2. Bấm 🎤. App hiện chữ ngay khi nói, kèm đồng hồ đếm ngược 30 giây.
3. App dừng khi bạn bấm dừng hoặc khi hết 30 giây.
4. **Ô chỉnh sửa bản chữ.** Bạn sửa chỗ app nghe nhầm và gõ tiếng Việt vào chỗ bí từ, đặt trong ngoặc vuông, ví dụ: `I want to [thăng tiến] in my career`.
5. Bấm **✨ Sửa giúp tôi**.
6. Kết quả hiển thị:
   - Câu gốc và câu đã sửa, chỗ thay đổi được tô màu
   - Danh sách chỗ sửa: loại lỗi và giải thích ngắn
   - Bản tự nhiên hơn
   - Từ tiếng Việt → từ tiếng Anh gợi ý (nếu có)
   - Cụm từ hay, có nút **➕ Lưu vào Word List**
   - 🔊 Nghe câu đã sửa (dùng giọng đọc có sẵn của trình duyệt)
   - 🔁 Nói lại

### Lưu ý kỹ thuật
- Cài đặt nhận giọng: `lang = 'en-US'`, `continuous = true`, `interimResults = true`.
- **Không nói tiếng Việt vào micro.** Bộ nhận giọng đang đặt là tiếng Anh nên sẽ nghe sai từ tiếng Việt. Hãy gõ tiếng Việt ở bước 4.
- Bộ nhận giọng có thể tự "sửa" lỗi nhỏ (mạo từ, chia động từ). Ô chỉnh sửa ở bước 4 giúp bạn nhìn thấy và giữ lại câu thật mình đã nói.
- App phải chạy qua `localhost` hoặc `https` thì mới dùng được micro.
- Nếu trình duyệt không hỗ trợ (ví dụ Firefox): hiện thông báo và cho gõ câu bằng tay.
- **Tô màu chỗ sửa:** app tự so sánh câu gốc với câu đã sửa theo từng từ, không dựa vào AI đánh dấu. Cách này ổn định hơn.

---

## 3. Mục Settings → 🤖 AI Prompts

Mỗi prompt có một thẻ riêng, ghi rõ tên và tab nào đang dùng nó:

```
┌─ 🎤 Speaking Correction  (dùng ở tab Speak) ─────────────┐
│ System prompt     [ textarea ]                           │
│ User prompt       [ textarea ]                           │
│ Biến dùng được: {transcript} {mode}                      │
│ 🔒 Định dạng kết quả: app tự thêm (xem chi tiết ▸)        │
│ [Thử prompt]  [Khôi phục mặc định]  [Lưu]                │
└──────────────────────────────────────────────────────────┘
┌─ ✍️ Sentence Practice  (dùng ở tab Write) ───────────────┐
│ System prompt     [ textarea ]                           │
│ User prompt       [ textarea ]                           │
│ Biến dùng được: {word} {meaning} {sentence}              │
│ 🔒 Định dạng kết quả: app tự thêm (xem chi tiết ▸)        │
│ [Thử prompt]  [Khôi phục mặc định]  [Lưu]                │
└──────────────────────────────────────────────────────────┘
```

### Quy tắc
- **Phần định dạng JSON được khóa trong code.** App tự gắn nó vào cuối user prompt mỗi lần gọi AI. Bạn chỉ sửa cách chấm, nên giao diện không bị hỏng.
- **Kiểm tra trước khi lưu:** nếu thiếu biến bắt buộc (`{transcript}` hoặc `{sentence}`), app cảnh báo và không lưu.
- **Thử prompt:** nhập một câu mẫu, gọi AI bằng prompt *đang soạn* (chưa lưu), rồi hiện kết quả thô.
- **Khôi phục mặc định:** đưa nội dung về bản mặc định trong code, sau đó bạn bấm Lưu.
- **Chưa có prompt nào trên Supabase** (lần đầu dùng, hoặc mạng lỗi): app dùng bản mặc định trong code.

---

## 4. Dữ liệu (Supabase)

Bảng mới `ai_prompts`, dùng cùng cách với bảng `stats` (mỗi user một dòng cho mỗi loại prompt):

```sql
create table ai_prompts (
  user_id       uuid not null references auth.users(id) on delete cascade,
  prompt_key    text not null check (prompt_key in ('speaking_correction', 'sentence_practice')),
  system_prompt text not null,
  user_prompt   text not null,
  updated_at    timestamptz not null default now(),
  primary key (user_id, prompt_key)
);

alter table ai_prompts enable row level security;

create policy "own prompts" on ai_prompts
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
```

- Đọc: `sb.select('ai_prompts')` chạy khi tải app, cùng lúc với `words`, `stats`, `categories`.
- Ghi: `sb.upsert('ai_prompts', {...})`.
- Bạn cần tự chạy đoạn SQL trên một lần trong Supabase Dashboard → SQL Editor.

---

## 5. Prompt mặc định: Speaking Correction (bản nháp)

**System**
```
You are an English speaking coach for a Vietnamese B1-B2 learner.
The input is a speech-to-text transcript of ONE spoken sentence:
it has no reliable punctuation, so do not correct punctuation or capitalization.
Words in [square brackets] are Vietnamese — the learner didn't know the English word;
replace them with the most natural English choice.
Goals: correct word choice, connect ideas smoothly, and make it sound like
everyday spoken English (not formal writing). Keep the learner's meaning.
```

**User**
```
Transcript: "{transcript}"
Correction mode: {mode}
- minimal: fix only clear errors
- natural: also rephrase what sounds unnatural
- upgrade: also suggest richer vocabulary and linking words
```

**🔒 Định dạng kết quả (khóa trong code)**
```json
{
  "corrected": "câu đã sửa",
  "changes": [
    { "from": "...", "to": "...", "type": "grammar | word_choice | naturalness | linking", "explanation": "..." }
  ],
  "natural_version": "cách người bản xứ hay nói",
  "vietnamese_terms": [ { "vi": "...", "en": "..." } ],
  "useful_phrases": [ { "phrase": "...", "meaning": "..." } ],
  "overall_feedback": "1-2 câu"
}
```

## 6. Sentence Practice: thay đổi
- Nội dung prompt giữ nguyên như hiện tại, chỉ chuyển ra Settings.
- Tách phần JSON đang viết lẫn trong user prompt (trong hàm `getAIFeedback`, file `script.js`) ra thành phần khóa.
- Biến `{word}`, `{meaning}`, `{sentence}` thay cho chuỗi đang ghép cứng trong code.
- Kết quả hiển thị ở tab Write giữ nguyên.

---

## 7. Thay đổi file dự kiến
| File | Thay đổi |
|---|---|
| `UI/index.html` | Thêm nút tab 🎤 Speak và nội dung tab; thêm mục AI Prompts trong Settings |
| `UI/script.js` | Ghi âm và chuyển chữ; gọi AI cho Speak; tải, lưu, kiểm tra prompt; `getAIFeedback` đọc prompt từ Settings |
| `UI/styles.css` | Giao diện tab Speak, tô màu chỗ sửa, thẻ prompt |
| `04_AI_PROMPTS.md` | Thêm prompt Speaking Correction |
| SQL (chạy tay) | Tạo bảng `ai_prompts` |
