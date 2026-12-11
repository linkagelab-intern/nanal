// 나날 — 일기 정리 서버 함수 (Vercel)
// 환경 변수 OPENAI_API_KEY 필요. 키는 이 파일에 직접 쓰지 마세요.
//
// 호출 1: 말버릇 정리 + 제목 (이 파일 안의 CLEAN_PROMPT)
// 호출 2: 경험 분석 — experience-prompt-v6.md 의 "1. 지침", "2. JSON 스키마", "모델"을 그대로 읽어서 씀.
//         프롬프트를 고치려면 md 파일만 고치면 됨. (파일 이름을 바꾸면 PROMPT_FILE과 vercel.json도 같이 바꾸기)

import { readFileSync } from 'node:fs';
import path from 'node:path';

const PROMPT_FILE = 'experience-prompt-v6.md';
const CLEAN_MODEL = 'gpt-4o-mini';
const PASS = 70; // 통과 기준: 유형별 합계(행동+결과+구체성+적합도)가 이 점수 이상일 때만 보여줌 (테스트 후 조정)

const CLEAN_PROMPT = `너는 음성 일기를 정리하는 도우미다. 두 가지를 한다.
1. text: 원문에서 말버릇(어, 음, 그니까, 약간, 막 등), 머뭇거림, 같은 말 반복만 지운다.
   - 단어를 바꾸거나, 새로 추가하거나, 문장을 다듬지 마라. 맞춤법과 띄어쓰기만 바로잡는다.
   - 말투(반말/존댓말)와 표현은 그대로 둔다.
2. title: 일기 내용을 담은 15자 이내 제목. 원문에 쓰인 말을 활용한다.`;

const cleanSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['text', 'title'],
  properties: { text: { type: 'string' }, title: { type: 'string' } }
};

// md 파일에서 지침·스키마·모델 읽기 (처음 한 번만)
let spec;
function loadSpec() {
  if (spec) return spec;
  const md = readFileSync(path.join(process.cwd(), PROMPT_FILE), 'utf8');
  const after = h => md.split(new RegExp(`^## ${h}\\.`, 'm'))[1] || '';
  const prompt = /```\n([\s\S]*?)\n```/.exec(after(1))?.[1];
  const schemaText = /```json\n([\s\S]*?)\n```/.exec(after(2))?.[1];
  const model = /^- 모델:\s*(\S+)/m.exec(md)?.[1];
  if (!prompt || !schemaText || !model) throw new Error(`${PROMPT_FILE}에서 지침/스키마/모델을 찾지 못했어요`);
  spec = { prompt, format: { type: 'json_schema', ...JSON.parse(schemaText) }, model: process.env.EXPERIENCE_MODEL || model };
  return spec;
}

async function openai(endpoint, body) {
  const r = await fetch(`https://api.openai.com/v1/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify(body)
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || `OpenAI ${r.status}`);
  return data;
}

// 호출 1: 말버릇 정리 + 제목
async function clean(raw) {
  const data = await openai('chat/completions', {
    model: CLEAN_MODEL,
    temperature: 0.2,
    messages: [{ role: 'system', content: CLEAN_PROMPT }, { role: 'user', content: raw }],
    response_format: { type: 'json_schema', json_schema: { name: 'diary', strict: true, schema: cleanSchema } }
  });
  const msg = data.choices?.[0]?.message;
  if (!msg?.content) throw new Error(msg?.refusal || '정리 응답이 비어 있어요');
  return JSON.parse(msg.content);
}

// 호출 2: 경험 분석 (md 기준, Responses API)
async function analyze(raw, date) {
  const { prompt, format, model } = loadSpec();
  const data = await openai('responses', {
    model,
    instructions: prompt,
    input: `날짜: ${date}\n일기:\n${raw}`, // md "3. 메시지 형식"
    text: { format },
    store: false
  });
  const parts = (data.output || []).flatMap(o => o.content || []);
  const refusal = parts.find(p => p.type === 'refusal');
  if (refusal) throw new Error(refusal.refusal);
  const text = parts.find(p => p.type === 'output_text')?.text;
  if (!text) throw new Error('경험 분석 응답이 비어 있어요');
  return JSON.parse(text).experiences || [];
}

// md "4. 코드가 할 일": 유형 2개까지, 유형별 합계 계산, 통과한 유형에만 보여주기
export function toCards(experiences) {
  const cards = [];
  for (const e of experiences) {
    const s = e.scores || {};
    const base = (s.action || 0) + (s.result || 0) + (s.specificity || 0);
    const types = (e.types || []).slice(0, 2)
      .filter(t => t.fit_score > 0)
      .map(t => ({ type: t.type, total: base + t.fit_score }));
    const passed = types.filter(t => t.total >= PASS);
    if (!passed.length) continue;
    const st = e.star || {};
    cards.push({
      title: e.title,
      summary: e.one_line,
      situation: st.situation || '',
      task: st.task || '',
      action: st.action || '',
      result: st.result || '',
      quote: e.source_quote || '',
      tags: (e.tags || []).slice(0, 3),
      types: passed.map(t => t.type),
      type: passed[0].type,
      scores: { ...s, types },
      reason: e.score_reason || '' // 화면에는 안 보임 (품질 점검용)
    });
  }
  return cards;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST만 가능해요' });
  if (!process.env.OPENAI_API_KEY) return res.status(500).json({ error: 'OPENAI_API_KEY가 설정되지 않았어요' });

  const raw = typeof req.body?.raw === 'string' ? req.body.raw.trim() : '';
  if (!raw) return res.status(400).json({ error: '내용이 없어요' });
  if (raw.length > 5000) return res.status(400).json({ error: '내용이 너무 길어요' });
  // 날짜는 AI가 아니라 코드가 붙임
  const date = /^\d{4}-\d{2}-\d{2}$/.test(req.body?.date) ? req.body.date : new Date().toISOString().slice(0, 10);

  // 일기 수정 후 다시 분석: 사용자가 고친 글은 그대로 두고 경험 분석(호출 2)만 다시 함
  if (req.body?.mode === 'cards') {
    try {
      return res.status(200).json({ cards: toCards(await analyze(raw, date)) });
    } catch (e) {
      console.error('경험 분석 실패:', e);
      return res.status(502).json({ error: `경험 분석 실패: ${e.message}` });
    }
  }

  // 두 호출을 동시에
  const [c, a] = await Promise.allSettled([clean(raw), analyze(raw, date)]);
  if (c.status === 'rejected') console.error('정리 실패:', c.reason);
  if (a.status === 'rejected') console.error('경험 분석 실패:', a.reason);
  if (c.status === 'rejected' && a.status === 'rejected') {
    return res.status(502).json({ error: `AI 처리 실패: ${a.reason.message}` });
  }

  const out = c.status === 'fulfilled' ? c.value : { text: raw, title: raw.slice(0, 15) };
  out.cards = a.status === 'fulfilled' ? toCards(a.value) : [];
  if (a.status === 'rejected') out.warning = `경험 분석 실패: ${a.reason.message}`;
  if (c.status === 'rejected') out.warning = `글 정리 실패: ${c.reason.message}`;
  return res.status(200).json(out);
}
