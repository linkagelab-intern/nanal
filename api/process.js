// 나날 — 일기 정리 서버 함수 (Vercel)
// 환경 변수 OPENAI_API_KEY 필요. 키는 이 파일에 직접 쓰지 마세요.

const MODEL = 'gpt-4o-mini'; // 쓸 모델로 바꾸세요
const TYPES = ['협업', '문제 해결', '리더십', '배움', '성과'];

const SYSTEM = `너는 음성 일기를 정리하는 도우미다. 세 가지를 한다.

1. text: 원문에서 말버릇(어, 음, 그니까, 약간, 막 등), 머뭇거림, 같은 말 반복만 지운다.
   - 단어를 바꾸거나, 새로 추가하거나, 문장을 다듬지 마라. 맞춤법과 띄어쓰기만 바로잡는다.
   - 말투(반말/존댓말)와 표현은 그대로 둔다.
2. title: 일기 내용을 담은 15자 이내 제목. 원문에 쓰인 말을 활용한다.
3. cards: 일·공부·활동·성장과 관련해 "직접 한 행동"이 있는 경험만 카드로 만든다.
   - 그런 내용이 없으면 빈 배열 []. 억지로 만들지 마라.
   - 한 일기에 서로 다른 경험이 있으면 최대 3개까지.
   - title(카드 제목)은 15자 이내.
   - summary: 이 경험을 1~2문장, 60자 안팎의 자연스러운 줄글로 요약한다. "~했다" 체로 쓴다.
   - STAR 형식으로 쓴다. 각각 한 문장, 25자 안팎, "~함" 같은 명사형으로 끝낸다.
     situation(상황): 어떤 상황이었는지
     task(과제): 그 상황에서 해결하거나 해내야 했던 일
     action(행동): 내가 직접 한 행동
     result(결과): 행동으로 생긴 결과나 변화
   - 원문에 없는 사실을 지어내지 마라. 과제는 상황에서 자연스럽게 알 수 있는 수준으로만 쓴다.
   - 결과가 원문에 없으면 result는 빈 문자열 ""로 둔다.
   - type은 다음 중 하나: 협업(함께 일하고 의견을 조율), 문제 해결(문제를 찾아 해결), 리더십(이끌고 책임짐), 배움(새로 익힘), 성과(수치나 결과가 남음).`;

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'title', 'cards'],
  properties: {
    text: { type: 'string' },
    title: { type: 'string' },
    cards: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'summary', 'situation', 'task', 'action', 'result', 'type'],
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
          situation: { type: 'string' },
          task: { type: 'string' },
          action: { type: 'string' },
          result: { type: 'string' },
          type: { type: 'string', enum: TYPES }
        }
      }
    }
  }
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 가능해요' });
  if (!process.env.OPENAI_API_KEY) return res.status(500).json({ error: 'OPENAI_API_KEY가 설정되지 않았어요' });

  const raw = typeof req.body?.raw === 'string' ? req.body.raw.trim() : '';
  if (!raw) return res.status(400).json({ error: '내용이 없어요' });
  if (raw.length > 5000) return res.status(400).json({ error: '내용이 너무 길어요' });

  try {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2, // 낮을수록 원문을 덜 바꿈
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: raw }
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'diary', strict: true, schema }
        }
      })
    });

    const data = await r.json();
    if (!r.ok) {
      console.error('OpenAI error:', data.error);
      return res.status(502).json({ error: data.error?.message || 'AI 호출 실패' });
    }

    const msg = data.choices?.[0]?.message;
    if (!msg?.content) return res.status(502).json({ error: msg?.refusal || 'AI 응답이 비어 있어요' });

    const out = JSON.parse(msg.content);
    out.cards = (out.cards || []).filter(c => TYPES.includes(c.type)).slice(0, 3);
    return res.status(200).json(out);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: `AI 처리 실패: ${e.message}` });
  }
}
