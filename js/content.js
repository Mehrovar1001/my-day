// Содержание плана: распорядок, задания на каждый день, мандала, книги, 6 месяцев.
// Всё здесь — по документу «Мой план: IELTS 6.5 и новый я».

export const TZ = 'Asia/Dushanbe';
export const PLAN_START = '2026-12-02';
export const EXAM_DAY = '2027-01-10';
export const WEEK1_MONDAY = '2026-12-07';

// ---------- Даты ----------
export function parseD(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
export function fmtD(dt) { return dt.toISOString().slice(0, 10); }
export function addDays(s, n) { const d = parseD(s); d.setUTCDate(d.getUTCDate() + n); return fmtD(d); }
export function diffDays(a, b) { return Math.round((parseD(a) - parseD(b)) / 86400000); }
export function dow(s) { return parseD(s).getUTCDay(); } // 0 = воскресенье
export function dayType(s) { const w = dow(s); return w === 6 ? 'saturday' : w === 0 ? 'sunday' : 'weekday'; }
export function mondayOf(s) { const w = dow(s); return addDays(s, w === 0 ? -6 : 1 - w); }
export function weekIdx(s) { return s < WEEK1_MONDAY ? 0 : Math.floor(diffDays(s, WEEK1_MONDAY) / 7) + 1; }
export function nowInTZ() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
export const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
export const MONTHS_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
export const DOW_RU = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
export function humanDate(s) { const d = parseD(s); return `${d.getUTCDate()} ${MONTHS_RU[d.getUTCMonth()]}, ${DOW_RU[d.getUTCDay()]}`; }

// ---------- Направления ----------
export const AREAS = {
  ielts: { name: 'IELTS', color: 'var(--c-ielts)' },
  sport: { name: 'Спорт', color: 'var(--c-sport)' },
  books: { name: 'Книги', color: 'var(--c-books)' },
  code: { name: 'Программирование', color: 'var(--c-code)' },
  mind: { name: 'Ум и дисциплина', color: 'var(--c-mind)' },
  uni: { name: 'Университеты', color: 'var(--c-uni)' },
  rest: { name: 'Отдых', color: 'var(--c-rest)' },
  other: { name: 'Другое', color: 'var(--c-rest)' },
};

// ---------- Распорядок по умолчанию ----------
export const DEFAULT_SCHEDULE = {
  weekday: [
    ['07:00', '07:30', 'Утро без телефона', 'morning', 'mind'],
    ['08:00', '15:00', 'Школа', 'school', 'other'],
    ['15:00', '16:00', 'Обед и отдых', 'rest', 'rest'],
    ['16:00', '17:50', 'IELTS блок 1', 'ielts1', 'ielts'],
    ['17:50', '18:30', 'Спорт', 'sport', 'sport'],
    ['18:30', '19:00', 'Душ и ужин', 'rest', 'rest'],
    ['19:00', '20:40', 'IELTS блок 2', 'ielts2', 'ielts'],
    ['20:40', '21:40', 'Свободное время', 'free', 'rest'],
    ['21:40', '22:10', 'Книга', 'book', 'books'],
    ['22:10', '22:20', 'Дневник и 3 задачи', 'journal', 'mind'],
    ['22:30', '23:00', 'Подготовка ко сну', 'sleep', 'sport'],
  ],
  saturday: [
    ['08:00', '08:30', 'Утро без телефона', 'morning', 'mind'],
    ['09:00', '12:00', 'Пробный тест IELTS', 'mock', 'ielts'],
    ['12:00', '13:00', 'Обед', 'rest', 'rest'],
    ['13:00', '14:00', 'Разбор ошибок', 'mistakes', 'ielts'],
    ['15:00', '16:00', 'Вузы и гранты', 'uni', 'uni'],
    ['17:00', '18:00', 'Прогулка или футбол', 'sport', 'sport'],
    ['18:00', '21:40', 'Свободное время', 'free', 'rest'],
    ['21:40', '22:10', 'Книга', 'book', 'books'],
    ['22:10', '22:20', 'Дневник и 3 задачи', 'journal', 'mind'],
    ['22:30', '23:00', 'Подготовка ко сну', 'sleep', 'sport'],
  ],
  sunday: [
    ['09:00', '09:30', 'Спокойное утро', 'morning', 'mind'],
    ['09:30', '18:00', 'Полный отдых', 'rest', 'rest'],
    ['18:00', '18:30', 'Обзор недели и Anki', 'review', 'mind'],
    ['18:30', '21:40', 'Свободное время', 'free', 'rest'],
    ['21:40', '22:10', 'Книга (по желанию)', 'book', 'books'],
    ['22:10', '22:20', 'Дневник и 3 задачи', 'journal', 'mind'],
    ['22:30', '23:00', 'Подготовка ко сну', 'sleep', 'sport'],
  ],
};

export const KINDS = {
  morning: 'Утро', school: 'Школа', rest: 'Отдых / еда', ielts1: 'Учёба, блок 1', ielts2: 'Учёба, блок 2',
  sport: 'Спорт', free: 'Свободное время', book: 'Книга', journal: 'Дневник', sleep: 'Сон', mock: 'Пробный тест',
  mistakes: 'Разбор ошибок', uni: 'Вузы и гранты', review: 'Обзор недели', custom: 'Своё (свои шаги)',
};

// ---------- Мандала ----------
export const MANDALA_GOAL = 'IELTS 6.5 и сильный я к 10 января';
export const MANDALA = [
  { id: 'L', name: 'Listening', items: ['1 секция в день', 'Разбор каждой ошибки', 'Сапольски на YouTube (англ.)', 'Подкаст 15 мин', 'Диктант 5 мин', 'Ловить ключевые слова', 'Тренировать варианты ответов', 'Пробный тест в субботу'] },
  { id: 'R', name: 'Reading', items: ['1 текст в день с таймером', 'True/False/Not Given', 'Matching headings', 'Skimming и scanning', 'Книга на англ. 20 мин', 'Выписывать новые слова', '20 мин на текст максимум', 'Разбор ошибок'] },
  { id: 'W', name: 'Writing', items: ['Эссе через день', 'Шаблон Task 2', 'Шаблон Task 1', '10 связок (however, moreover…)', 'План перед эссе 5 мин', 'Считать слова (250+)', 'Проверка с Claude', 'Переписать слабое эссе'] },
  { id: 'S', name: 'Speaking', items: ['10 мин записи в день', 'Part 2 по карточкам', 'Отвечать 2 минуты без пауз', 'Говорить сам с собой на англ.', 'Слушать свою запись', 'Идиомы и фразы', 'Части 1 и 3 по темам', 'Пробный разговор с Claude'] },
  { id: 'M', name: 'Память', items: ['Anki 20 слов в день', 'Пересказ прочитанного', 'Повтор слов утром', 'Метод дворца памяти', 'Учить фразами, не словами', 'Сон 8 часов', 'Записывать от руки', 'Объяснить тему другому'] },
  { id: 'B', name: 'Тело', items: ['Спорт 30 мин', 'Отжимания и приседания', 'Бег через день', 'Планка', 'Сон до 23:00', '2 литра воды', 'Меньше сладкого', 'Прогулка без телефона'] },
  { id: 'U', name: 'Ум и психика', items: ['Пауза перед ответом', '«Дай подумаю» вместо «да»', 'Дневник вечером 5 мин', 'Наблюдать за людьми', 'Вопрос в ответ на провокацию', 'Дышать 4-4-4 при стрессе', '3 благодарности за день', 'Не сравнивать себя с другими'] },
  { id: 'D', name: 'Дисциплина', items: ['Телефон в другой комнате', 'Аниме после плана', '3 задачи на завтра', 'Правило 2 минут', 'Отмечать каждый день в трекере', 'Одно время для учёбы', 'Пропуск 1 день, не 2', 'Обзор недели в воскресенье'] },
];
export function mandalaLabel(cell) {
  const dir = MANDALA.find(d => d.id === cell[0]);
  return dir ? `${dir.name}: ${dir.items[Number(cell.slice(1)) - 1]}` : cell;
}

// ---------- План IELTS по неделям ----------
export const WEEKS = [
  { n: 0, dates: '2–6 декабря', focus: 'Старт: регистрация на экзамен, Anki, мандала, диагностический тест в субботу', goal: 'Знаю свой точный уровень и слабые места' },
  { n: 1, dates: '7–13 декабря', focus: 'Listening + Reading: типы заданий, стратегии. Writing Task 2: структура эссе', goal: 'Listening и Reading 5.5+' },
  { n: 2, dates: '14–20 декабря', focus: 'Writing Task 2 через день, Speaking Part 2 каждый день, Reading с таймером', goal: '3 эссе проверены' },
  { n: 3, dates: '21–27 декабря', focus: 'Writing Task 1 (графики), Speaking Parts 1 и 3, Listening Section 3–4', goal: 'Все части не ниже 6.0, общий — 6.5' },
  { n: 4, dates: '28 декабря – 3 января', focus: 'Полные тесты через день, работа над ошибками. Новый год — 1 день отдыха', goal: '6.5 на пробнике — с запасом до экзамена' },
  { n: 5, dates: '4–10 января', focus: '2 полных теста, повтор шаблонов, сон и спокойствие. Накануне экзамена не учусь', goal: 'Экзамен 6.5' },
];

export const SIX_MONTHS = [
  { m: 'Декабрь', main: 'IELTS 3–4 часа в день', code: 'Нет', uni: '1 час в субботу: список 15–20 вузов и грантов', books: 'Шопенгауэр, начало Чалдини' },
  { m: 'Январь', main: 'IELTS до 10-го, потом 3 дня отдыха', code: 'Python: повтор основ, 1–2 задачи в день', uni: 'Сократить список до 5–8, собрать документы', books: 'Чалдини' },
  { m: 'Февраль', main: 'Подача заявок с ранними дедлайнами', code: 'Алгоритмы: сортировки, бинарный поиск, Codeforces Div. 3–4', uni: 'Мотивационное письмо, рекомендации учителей', books: 'Маршалл' },
  { m: 'Март', main: 'Подача остальных заявок', code: 'Структуры данных, первый маленький проект на GitHub', uni: 'Следить за письмами, интервью', books: 'Фергюсон' },
  { m: 'Апрель', main: 'Портфолио и школа', code: 'Динамическое программирование, графы; свои проекты', uni: 'Ответы вузов, выбор', books: 'Брайсон' },
  { m: 'Май', main: 'Выпускные экзамены в школе', code: 'Поддерживающий режим: 3 задачи в неделю', uni: 'Виза и подготовка к переезду', books: 'Брайсон' },
];

// ---------- Материалы ----------
// Практика: Cambridge 17 T1–T3 и 18 T1–T2. Пробники: остальные тесты.
const PRACTICE_TESTS = [[17, 1], [17, 2], [17, 3], [18, 1], [18, 2]];
const LISTENING_SEQ = []; PRACTICE_TESTS.forEach(([b, t]) => [1, 2, 3, 4].forEach(s => LISTENING_SEQ.push(`Cambridge ${b}, Test ${t}, Listening Part ${s}`)));
const READING_SEQ = []; PRACTICE_TESTS.forEach(([b, t]) => [1, 2, 3].forEach(p => READING_SEQ.push(`Cambridge ${b}, Test ${t}, Reading Passage ${p}`)));
const TASK1_SEQ = PRACTICE_TESTS.map(([b, t]) => `Cambridge ${b}, Test ${t}, Writing Task 1`);
const MOCKS = {
  '2026-12-05': 'Cambridge 17, Test 4 (диагностика)',
  '2026-12-12': 'Cambridge 18, Test 3',
  '2026-12-19': 'Cambridge 18, Test 4',
  '2026-12-26': 'Cambridge 19, Test 1',
  '2026-12-28': 'Cambridge 19, Test 2',
  '2026-12-30': 'Cambridge 19, Test 3',
  '2027-01-02': 'Cambridge 19, Test 4',
  '2027-01-04': 'Cambridge 16, Test 1 (или любой новый тест)',
  '2027-01-06': 'Cambridge 16, Test 2 (или любой новый тест)',
};
const REST_DAYS = { '2027-01-01': 'Новый год — день отдыха без чувства вины 🎉', '2027-01-09': 'Накануне экзамена не учусь: прогулка, сон, спокойствие', '2027-01-11': 'Отдых после экзамена (1/3)', '2027-01-12': 'Отдых после экзамена (2/3)', '2027-01-13': 'Отдых после экзамена (3/3)' };

export const TASK2 = [
  'Some people think that the best way to reduce crime is to give longer prison sentences. Others believe there are better ways. Discuss both views and give your opinion.',
  'In many countries young people are leaving rural areas to work in cities. What problems does this cause? What solutions can you suggest?',
  'Some people believe that university education should be free for all students. To what extent do you agree or disagree?',
  'Nowadays many people spend a lot of time on social media. Do the advantages outweigh the disadvantages?',
  'Some people say children should start learning a foreign language at primary school rather than secondary school. Do the advantages outweigh the disadvantages?',
  'Governments should spend more money on public transport than on building new roads. To what extent do you agree or disagree?',
  'Some people think international tourism benefits local communities, while others think it causes problems. Discuss both views and give your opinion.',
  'In some countries the number of people living alone is increasing. Why is this happening? Is it a positive or negative development?',
  'Physical education should be a compulsory daily subject at school. To what extent do you agree or disagree?',
  'Technology has made it easier for people to work from home. Is this a positive or negative development?',
  'Famous athletes and entertainers earn too much money compared with doctors and teachers. To what extent do you agree or disagree?',
  'Environmental problems are too big for individuals to solve; only governments and large companies can make a difference. To what extent do you agree or disagree?',
  'More and more students choose to study abroad. What are the advantages and disadvantages for the students?',
  'Some people think parents should teach children how to be good members of society. Others believe school is the best place for this. Discuss both views and give your opinion.',
  'Many people now read news online rather than in printed newspapers. Why is this happening? Is it a positive development?',
  'Some people think older people should retire at a fixed age, while others think they should work as long as they want. Discuss both views and give your opinion.',
];

export const PART1 = [
  ['Hometown', ['Where is your hometown?', 'What do you like most about it?', 'Has it changed in recent years?']],
  ['Studies', ['What subjects are you studying?', 'Which subject do you like most? Why?', 'What do you want to study in the future?']],
  ['Food', ['What is your favourite food?', 'Do you prefer eating at home or outside?', 'Is there any food you did not like as a child?']],
  ['Weather', ['What is the weather like in your country?', 'Which season do you like most?', 'Does the weather change your mood?']],
  ['Music', ['What kind of music do you like?', 'When do you usually listen to music?', 'Did you learn to play an instrument?']],
  ['Sport', ['Do you like doing sport?', 'What sport is popular in your country?', 'Did you play sports as a child?']],
  ['Mobile phones', ['How often do you use your phone?', 'What do you mostly use it for?', 'Could you live without a phone for a week?']],
  ['Reading', ['Do you like reading?', 'What kind of books do you read?', 'Do you prefer paper books or e-books?']],
  ['Friends', ['Do you have many friends?', 'What do you usually do together?', 'Is it easy to make new friends?']],
  ['Weekends', ['What do you usually do at weekends?', 'What did you do last weekend?', 'Are weekends important for you?']],
  ['Travel', ['Do you like travelling?', 'Where did you go on your last trip?', 'Do you prefer travelling alone or with others?']],
  ['Sleep', ['How many hours do you sleep?', 'Do you sleep in the afternoon?', 'What helps you sleep well?']],
  ['Internet', ['How much time do you spend online?', 'What websites do you visit often?', 'Is the internet good for learning?']],
  ['Family', ['Tell me about your family.', 'Do you spend a lot of time with your family?', 'Who are you closest to in your family?']],
  ['Holidays', ['What is your favourite holiday?', 'How do you celebrate it?', 'Did holidays feel different when you were a child?']],
  ['Learning languages', ['Why are you learning English?', 'What is difficult about learning English?', 'Would you like to learn another language?']],
];

export const PART2 = [
  ['Describe a book you read that you found useful.', ['what the book was', 'when you read it', 'what it was about', 'and explain why it was useful'], ['Do young people read less than before? Why?', 'Are e-books better than paper books?', 'What can parents do to make children read more?']],
  ['Describe a person who has influenced you.', ['who this person is', 'how you know them', 'what they did', 'and explain how they influenced you'], ['Who are role models for teenagers today?', 'Are celebrities good role models?', 'How do parents influence their children?']],
  ['Describe a place in your country you would like to visit.', ['where it is', 'what you know about it', 'who you would go with', 'and explain why you want to go there'], ['Why do people like to travel?', 'Is tourism good for small towns?', 'How will travel change in the future?']],
  ['Describe a skill that took you a long time to learn.', ['what the skill is', 'when you started', 'how you learned it', 'and explain why it took so long'], ['What skills should children learn at school?', 'Is it better to learn from a teacher or online?', 'Why do some people give up learning?']],
  ['Describe a time you helped someone.', ['who you helped', 'when it happened', 'how you helped', 'and explain how you felt'], ['Do people help each other less than in the past?', 'Should schools teach children to help others?', 'Why do some people volunteer?']],
  ['Describe a piece of technology you use every day.', ['what it is', 'when you got it', 'how you use it', 'and explain how your life would be without it'], ['Has technology made life easier?', 'Do old people find technology difficult?', 'What technology will be important in the future?']],
  ['Describe a memorable trip you took.', ['where you went', 'who you went with', 'what you did', 'and explain why it was memorable'], ['Why do people take photos when travelling?', 'Is it better to travel with family or friends?', 'Should schools organise trips for students?']],
  ['Describe a goal you want to achieve in the future.', ['what the goal is', 'when you set it', 'what you are doing to achieve it', 'and explain why it is important to you'], ['Do young people set goals more often now?', 'Is it better to have big or small goals?', 'How can parents help children reach their goals?']],
  ['Describe a time when you were very busy.', ['when it was', 'what you had to do', 'how you managed', 'and explain how you felt about it'], ['Why are people so busy today?', 'Is it good to be busy all the time?', 'How can people manage their time better?']],
  ['Describe a teacher you remember well.', ['who the teacher was', 'what subject they taught', 'what they were like', 'and explain why you remember them'], ['What makes a good teacher?', 'Will computers replace teachers?', 'Should teachers be paid more?']],
  ['Describe a sport or physical activity you enjoy.', ['what it is', 'when you do it', 'who you do it with', 'and explain why you enjoy it'], ['Why do some people not like sport?', 'Should the government build more sports centres?', 'Is professional sport too commercial?']],
  ['Describe a film or series you enjoyed.', ['what it was', 'when you watched it', 'what it was about', 'and explain why you enjoyed it'], ['Why do people like watching films?', 'Is it better to watch films at home or in the cinema?', 'Can films teach us something?']],
  ['Describe a traditional celebration in your country.', ['what it is', 'when it happens', 'what people do', 'and explain why it is important'], ['Are traditional celebrations still important for young people?', 'How have celebrations changed?', 'Should schools teach about traditions?']],
  ['Describe a time you had to make a difficult decision.', ['what the decision was', 'when you made it', 'what you decided', 'and explain why it was difficult'], ['Who should young people ask for advice?', 'Do people make decisions too quickly today?', 'Are older people better at making decisions?']],
  ['Describe a website or app you find useful.', ['what it is', 'how you found it', 'what you use it for', 'and explain why it is useful'], ['Do people spend too much time on apps?', 'Should children be allowed to use apps?', 'How do apps make money?']],
  ['Describe a friend you have known for a long time.', ['who this friend is', 'how you met', 'what you do together', 'and explain why the friendship has lasted'], ['What makes a good friend?', 'Is it easier to make friends online?', 'Do friendships change as people get older?']],
];

// Книги
const SCHOP_END = '2026-12-21';
const CIALDINI = ['1. Weapons of Influence', '2. Reciprocation', '3. Liking', '4. Social Proof', '5. Authority', '6. Scarcity', '7. Commitment and Consistency', '8. Unity'];
const MARSHALL = ['Russia', 'China', 'USA', 'Western Europe', 'Africa', 'The Middle East', 'India and Pakistan', 'Korea and Japan', 'Latin America', 'The Arctic'];
const FERGUSON = ['Introduction', '1. Dreams of Avarice', '2. Of Human Bondage', '3. Blowing Bubbles', '4. The Return of Risk', '5. Safe as Houses', '6. From Empire to Chimerica', 'Afterword'];

function bookFor(date) {
  if (date < PLAN_START) return null;
  if (date <= SCHOP_END) {
    const i = diffDays(date, PLAN_START);
    const a = Math.min(i * 2 + 1, 37), b = a + 1;
    return { title: 'Шопенгауэр — «The Art of Being Right»', part: `уловки ${a}–${b} из 38`, short: 'Шопенгауэр' };
  }
  if (date < '2027-02-01') {
    const i = diffDays(date, addDays(SCHOP_END, 1));
    const ch = Math.min(Math.floor(i / 5), CIALDINI.length - 1);
    return { title: 'Чалдини — «Influence»', part: `глава ${CIALDINI[ch]}, ~15 страниц`, short: 'Чалдини' };
  }
  if (date < '2027-03-01') {
    const i = diffDays(date, '2027-02-01');
    return { title: 'Маршалл — «Prisoners of Geography»', part: `глава «${MARSHALL[Math.min(Math.floor(i / 3), 9)]}», ~15 страниц`, short: 'Маршалл' };
  }
  if (date < '2027-04-01') {
    const i = diffDays(date, '2027-03-01');
    return { title: 'Фергюсон — «The Ascent of Money»', part: `${FERGUSON[Math.min(Math.floor(i / 4), 7)]}, ~15 страниц`, short: 'Фергюсон' };
  }
  const i = diffDays(date, '2027-04-01');
  return { title: 'Брайсон — «A Short History of Nearly Everything»', part: `глава ${Math.min(Math.floor(i / 2) + 1, 30)}, ~12 страниц`, short: 'Брайсон' };
}

// Индексы "учебных дней" для последовательностей
function studyIndex(date) {
  let n = 0;
  for (let d = PLAN_START; d < date; d = addDays(d, 1)) if (dayType(d) === 'weekday' && !MOCKS[d] && !REST_DAYS[d]) n++;
  return n;
}
function dayIndex(date) { return Math.max(0, diffDays(date, PLAN_START)); }
const pick = (arr, i) => arr[((i % arr.length) + arr.length) % arr.length];

function awl(date) {
  const i = dayIndex(date); const start = i * 20;
  if (start >= 570) return 'новых AWL больше нет — добавь 20 слов из своих ошибок';
  const sub = Math.floor(start / 60) + 1, from = (start % 60) + 1;
  return `Academic Word List, подсписок ${sub}, слова ${from}–${Math.min(from + 19, sub === 10 ? 30 : 60)}`;
}
let sapolskyCache = {};
function sapolsky(date) {
  if (sapolskyCache[date]) return sapolskyCache[date];
  let n = 0; for (let d = PLAN_START; d <= date; d = addDays(d, 1)) if ([2, 4].includes(dow(d))) n++;
  return (sapolskyCache[date] = Math.min(Math.max(n, 1), 25));
}

// ---------- Шаги ----------
// Шаг: { t: текст, min: минут, m: клетка мандалы, area }
const S = (t, min, m, area) => ({ t, min, m: m || null, area: area || null });

function essaySteps(topic, rewrite) {
  return [
    S('План эссе 5 минут: позиция, 2 главные идеи, примеры', 5, 'W5'),
    S(`Task 2, 40 минут. Тема: «${topic}»`, 40, 'W1'),
    S('Используй минимум 5 связок (however, moreover, therefore…)', 0, 'W4'),
    S('Посчитай слова: 250+', 2, 'W6'),
    S('Отправь эссе Claude: оценка по 4 критериям IELTS и 3 главные ошибки', 10, 'W7'),
    ...(rewrite ? [S('Перепиши самый слабый абзац с учётом замечаний', 15, 'W8')] : []),
  ];
}
function listeningSteps(i, sec34) {
  let src = pick(LISTENING_SEQ, i);
  if (sec34) { const k = (i * 2) % LISTENING_SEQ.length; src = LISTENING_SEQ[(k - (k % 4)) + 2 + (i % 2)]; }
  return [
    S(`Listening: ${src}`, 10, 'L1'),
    S('До записи: подчеркни ключевые слова в вопросах', 2, 'L6'),
    S('Разбери каждую ошибку: где был ответ в скрипте, почему пропустил', 10, 'L2'),
  ];
}
function readingSteps(i) {
  return [
    S(`Reading: ${pick(READING_SEQ, i)} — таймер 20 минут, не больше`, 20, 'R7'),
    S('Сначала skimming за 2 минуты: о чём каждый абзац', 0, 'R4'),
    S('Разбор ошибок: найди в тексте строку с ответом', 10, 'R8'),
    S('Выпиши 5 новых слов в Anki (фразами, не словами)', 5, 'R6'),
  ];
}
function speakingSteps(date, mode) {
  const i = dayIndex(date);
  if (mode === 'p2') {
    const [q, pts, p3] = pick(PART2, i);
    return [
      S(`Speaking Part 2: «${q}» You should say: ${pts.join('; ')}. 1 мин подготовки, говори 2 минуты без пауз, записывай`, 4, 'S2'),
      S(`Part 3: ${p3.join(' / ')}`, 5, 'S7'),
      S('Послушай свою запись, выпиши 2 ошибки', 3, 'S5'),
    ];
  }
  const [topic, qs] = pick(PART1, i);
  const [q2, pts] = pick(PART2, i + 5);
  return [
    S(`Speaking Part 1 «${topic}»: ${qs.join(' / ')} — запись на телефон`, 4, 'S1'),
    S(`Part 2: «${q2}» (${pts.join('; ')}), 2 минуты без пауз`, 4, 'S3'),
    S('Послушай свою запись и выпиши 2 ошибки', 2, 'S5'),
  ];
}

function mockSteps(date) {
  return [
    S(`Полный тест: ${MOCKS[date]}. Телефон в другую комнату`, 0, 'D1'),
    S('Listening — 30 минут без пауз', 30, 'L8'),
    S('Reading — 60 минут, 3 текста', 60, 'R1'),
    S('Writing — Task 1 (20 мин) + Task 2 (40 мин)', 60, 'W1'),
    S('Speaking — запиши Parts 1–3 (14 мин) или проведи с Claude', 14, 'S8'),
    S('Посчитай баллы и внеси их в «Прогресс → Пробники»', 5, null),
  ];
}

function programmingSteps(date) {
  const m = parseD(date).getUTCMonth(); const i = diffDays(date, '2027-01-14');
  const pyTopics = ['переменные и типы', 'условия if/else', 'циклы for и while', 'функции', 'списки', 'строки', 'словари', 'множества и кортежи', 'работа с файлами', 'list comprehension', 'исключения', 'модули', 'классы — основы', 'повторение'];
  const algo = ['сортировки', 'бинарный поиск', 'два указателя', 'префиксные суммы', 'жадные алгоритмы', 'математика: делимость, НОД', 'рекурсия', 'повторение'];
  const ds = ['стек и очередь', 'хеш-таблицы', 'связный список', 'деревья', 'куча (heap)', 'проект на GitHub'];
  const adv = ['динамическое программирование', 'графы: BFS', 'графы: DFS', 'кратчайшие пути', 'свой проект'];
  let topic;
  if (m === 0) topic = `Python: ${pick(pyTopics, i)}`;
  else if (m === 1) topic = `Алгоритмы: ${pick(algo, Math.floor(i / 3))}`;
  else if (m === 2) topic = `Структуры данных: ${pick(ds, Math.floor(i / 4))}`;
  else if (m === 3) topic = `${pick(adv, Math.floor(i / 5))}`;
  else topic = 'Поддерживающий режим';
  if (m === 4) return [S('Телефон в другую комнату', 0, 'D1'), S('Задача на Codeforces (3 в неделю) или работа над проектом', 50, null, 'code'), S('Запиши, что выучил, 3 строки', 5, 'M2', 'code')];
  return [
    S('Телефон в другую комнату (+20 сек трения). Начни с 2 минут', 1, 'D1'),
    S(`Тема: ${topic} — теория 25 мин`, 25, null, 'code'),
    S(m >= 1 ? '2 задачи на Codeforces (Div. 3–4) по теме' : '1–2 задачи по теме (Codeforces или учебник)', 50, null, 'code'),
    S('Объясни тему своими словами за 3 минуты (метод Фейнмана)', 5, 'M8', 'code'),
  ];
}
function docsSteps(date) {
  const m = parseD(date).getUTCMonth();
  const map = {
    0: ['Сократи список вузов до 5–8 на вкладке «Вузы»', 'Собери документы: аттестат, паспорт, переводы', 'Проверь дедлайны на официальных сайтах'],
    1: ['Мотивационное письмо: напиши/улучши 1 абзац', 'Попроси рекомендацию у учителя', 'Подай заявки с ранними дедлайнами'],
    2: ['Подай оставшиеся заявки', 'Проверь почту и личные кабинеты вузов', 'Подготовка к интервью: 3 вопроса вслух на английском'],
    3: ['Портфолио: опиши свой проект на GitHub', 'Сравни ответы вузов на вкладке «Вузы»'],
    4: ['Виза и документы для переезда', 'Английский: 1 подкаст 15 мин'],
  };
  return (map[m] || map[4]).map(t => S(t, 25, null, 'uni'));
}

const SPORT_STRENGTH = w => [
  S(`Отжимания 4×${10 + 2 * w}`, 8, 'B2'), S(`Приседания 4×${15 + 2 * w}`, 8, 'B2'),
  S(`Планка 3×${40 + 5 * w} сек`, 5, 'B4'), S(`Выпады 3×${10 + 2 * w} на каждую ногу`, 7, 'B1'),
];
const SPORT_RUN = () => [S('Бег или быстрая ходьба 20–25 минут', 25, 'B3'), S('Растяжка 10 минут', 10, 'B1')];

// Главная функция: шаги для блока в конкретный день
export function blockContent(block, date, ctx = {}) {
  // Обычные пользователи (не владелец IELTS-плана): только свои шаги из блока
  const kind = ctx.own && !String(block.kind || '').startsWith('skill:') ? 'custom' : (block.kind || 'custom');
  const w = weekIdx(date); const wd = dow(date);
  const ielts = date <= EXAM_DAY; const rest = REST_DAYS[date];
  const out = { title: block.title, steps: [], note: null, area: block.area || 'other' };

  if (date === EXAM_DAY && ['ielts1', 'ielts2', 'mock', 'mistakes', 'review'].includes(kind)) {
    out.title = 'День цели: IELTS';
    out.steps = [S('Если экзамен сегодня: паспорт, ручки, вода, приди за 30 минут', 0, null), S('Дыхание 4-4-4 перед каждой частью', 2, 'U6'), S('Не учи ничего нового. Ты готов(а) настолько, насколько нужно', 0, 'U8'), S('Вечером: отдых и гордость собой', 0, 'U7')];
    return out;
  }

  switch (kind) {
    case 'morning':
      out.steps = [S('Стакан воды', 1, 'B6'), S('Первые 30 минут без телефона', 0, 'D1'), S(dayType(date) === 'sunday' ? 'Anki: только повтор 10 минут' : 'Anki: повтор вчерашних слов 10 минут', 10, 'M3')];
      break;
    case 'school':
      out.steps = ielts && !rest
        ? [S(`На переменах — Anki 20 новых слов: ${awl(date)}`, 20, 'M1'), S('Учи фразами: придумай с 3 словами свои предложения', 0, 'M5')]
        : [S('На переменах — Anki повтор 10 минут', 10, 'M1')];
      break;
    case 'ielts1': {
      if (rest) { out.title = 'Отдых'; out.note = rest; out.area = 'rest'; break; }
      if (!ielts) { out.title = 'Программирование'; out.area = 'code'; out.steps = programmingSteps(date); break; }
      const si = studyIndex(date);
      out.steps = [S('Телефон в другую комнату (+20 сек трения). Правило 2 минут: начни ровно на 2 минуты', 1, 'D1')];
      if (MOCKS[date]) {
        out.title = 'Полный тест: Listening + Reading';
        out.steps.push(S(`${MOCKS[date]} — Listening 30 минут`, 30, 'L8'), S(`${MOCKS[date]} — Reading 60 минут`, 60, 'R1'), S('Проверь ответы и запиши баллы в «Прогресс»', 10, null));
      } else if (w === 0) {
        if (date === PLAN_START) {
          out.title = 'IELTS: старт';
          out.steps.push(S('Узнай даты экзамена в начале января (British Council или IDP) и запишись', 20, null), S('Установи Anki и добавь первые 20 слов', 15, 'M1'), S('Найди книги Cambridge IELTS 17, 18, 19', 10, null), S('Мандала: нарисуй 9×9 от руки и повесь над столом', 20, 'D5'));
        } else if (dow(date) === 5) {
          out.title = 'Speaking + Listening: первое знакомство';
          out.steps.push(S('Speaking: запиши себя 2 минуты на тему «My daily routine» и послушай', 10, 'S1'), S('Выучи 10 фраз для Speaking: In my opinion, To be honest, The main reason is…', 15, 'S6'), ...listeningSteps(2), S('Завтра диагностический тест: подготовь Cambridge 17, Test 4, таймер и тихое место', 5, null));
        } else {
          out.title = 'Writing: шаблон Task 2';
          out.steps.push(S('Изучи формат IELTS: 4 части, время, баллы', 15, null), S('Шаблон Task 2: вступление → 2 абзаца → вывод. Выпиши в тетрадь от руки', 20, 'W2'), S('Выучи 10 связок: however, moreover, therefore, in addition, for example, on the other hand, as a result, in contrast, firstly, in conclusion', 15, 'W4'), ...essaySteps(pick(TASK2, 0)).slice(0, 2));
        }
      } else if (w === 1) {
        if ([1, 3, 5].includes(wd)) { out.title = 'Writing Task 2'; if (wd === 1) out.steps.push(S('Повтори шаблон Task 2 (10 мин)', 10, 'W2')); out.steps.push(...essaySteps(pick(TASK2, si))); }
        else { out.title = 'Listening + Reading: стратегии'; out.steps.push(S(wd === 2 ? 'Стратегии Listening: form completion, multiple choice, maps — 20 минут' : 'Стратегии Reading: True / False / Not Given — 20 минут', 20, wd === 2 ? 'L7' : 'R2'), ...listeningSteps(si * 2 + 1), ...readingSteps(si * 2 + 1).slice(0, 3)); }
      } else if (w === 2) {
        if ([1, 3, 5].includes(wd)) { out.title = 'Writing Task 2'; out.steps.push(...essaySteps(pick(TASK2, si), wd === 5)); }
        else { out.title = 'Reading с таймером'; out.steps.push(S('Matching headings: стратегия 10 минут', 10, 'R3'), ...readingSteps(si * 2), ...readingSteps(si * 2 + 1).slice(0, 1)); }
      } else if (w === 3) {
        if ([1, 3, 5].includes(wd)) { out.title = 'Writing Task 1 (графики)'; out.steps.push(S('Шаблон Task 1: вступление (перефраз) → обзор → 2 абзаца с цифрами', 15, 'W3'), S(`${pick(TASK1_SEQ, si)} — 20 минут, 150+ слов`, 20, 'W1'), S('Отправь Claude на проверку', 10, 'W7'), S('Выучи 10 фраз для графиков: rose sharply, remained stable…', 10, 'S6')); }
        else { out.title = 'Writing Task 2 + переписать слабое'; out.steps.push(...essaySteps(pick(TASK2, si), true)); }
      } else {
        // недели 4–5: подготовка между полными тестами
        if (date === '2027-01-08') { out.title = 'Лёгкий повтор'; out.steps.push(S('Повтор шаблонов Task 1 и Task 2 — 30 минут, не больше', 30, 'W2'), S('Остальное — отдых и прогулка', 0, 'B8')); }
        else if (w === 5) { out.title = 'Повтор шаблонов + эссе'; out.steps.push(S('Шаблоны Task 1 и Task 2, 10 связок — повтор', 20, 'W2'), ...essaySteps(pick(TASK2, si))); }
        else { out.title = 'Работа над ошибками'; out.steps.push(S('Разбери ошибки вчерашнего теста: Listening и Reading', 30, 'L2'), S('Перепиши самое слабое эссе', 30, 'W8'), ...essaySteps(pick(TASK2, si)).slice(0, 2)); }
      }
      break;
    }
    case 'ielts2': {
      if (rest) { out.title = 'Отдых'; out.note = rest; out.area = 'rest'; break; }
      if (!ielts) { out.title = 'Вузы и документы'; out.area = 'uni'; out.steps = docsSteps(date); break; }
      const si = studyIndex(date);
      if (MOCKS[date]) {
        out.title = 'Полный тест: Writing + Speaking';
        out.steps = [S(`${MOCKS[date]} — Writing Task 1 + Task 2 (60 минут)`, 60, 'W1'), S('Speaking Parts 1–3 с Claude или на запись (14 минут)', 14, 'S8'), S('Отправь эссе Claude на оценку', 10, 'W7')];
        break;
      }
      if (date === '2027-01-08') { out.title = 'Отдых и сон'; out.steps = [S('Speaking 10 минут — просто поговори на английском о своём дне', 10, 'S4'), S('Лечь пораньше', 0, 'B5')]; break; }
      out.title = w >= 3 ? 'Listening, Reading, Speaking 1 и 3' : 'Listening, Reading, Speaking';
      out.steps = [
        ...listeningSteps(si * 2, w === 3),
        ...readingSteps(si * 2),
        ...speakingSteps(date, w === 2 ? 'p2' : 'p1'),
      ];
      if ([2, 4].includes(wd)) out.steps.push(S(`Сапольски, Human Behavioral Biology — лекция ${sapolsky(date)}, 15 минут с английскими субтитрами`, 15, 'L3'));
      else if (wd === 5) out.steps.push(S('Диктант 5 минут: запиши кусок записи слово в слово', 5, 'L5'));
      else out.steps.push(S('Подкаст на английском 15 минут (BBC 6 Minute English и т. п.)', 15, 'L4'));
      break;
    }
    case 'mock':
      if (MOCKS[date]) { out.steps = mockSteps(date); if (date === '2026-12-05') out.title = 'Диагностический тест IELTS'; }
      else if (date === '2027-01-09') { out.title = 'Отдых перед экзаменом'; out.note = REST_DAYS[date]; out.area = 'rest'; }
      else if (!ielts) { out.title = 'Субботняя практика'; out.area = 'code'; out.steps = [S('2–3 задачи на Codeforces или работа над проектом', 90, null, 'code'), S('Английский: 1 тест Reading для поддержания уровня', 30, 'R1')]; }
      else out.steps = [S('Полный тест (любой новый Cambridge)', 180, 'L8')];
      break;
    case 'mistakes':
      if (date === '2027-01-09' || !MOCKS[date]) { out.title = !ielts ? 'Разбор недели' : 'Отдых'; out.steps = !ielts ? [S('Разбери ошибки в задачах за неделю', 30, null, 'code')] : []; break; }
      out.steps = [S('Listening: разбери каждую ошибку по скрипту', 20, 'L2'), S('Reading: найди строки с правильными ответами', 20, 'R8'), S('Writing: сравни с критериями IELTS вместе с Claude', 15, 'W7'), S('Запиши 3 главные слабости недели', 5, null)];
      break;
    case 'uni': {
      const m = parseD(date).getUTCMonth();
      out.steps = m === 11
        ? [S('Найди 3–5 вузов или стипендий (Stipendium Hungaricum, Türkiye Bursları, GKS, CSC, bachelorsportal.com)', 40, null, 'uni'), S('Добавь их на вкладку «Вузы» с дедлайнами', 15, null, 'uni'), S('Не думай об этом до следующей субботы 🙂', 0, 'U8')]
        : docsSteps(date);
      break;
    }
    case 'sport': {
      const ww = Math.min(w, 10);
      if (rest && date !== '2027-01-09') { out.steps = [S('Прогулка без телефона 30 минут', 30, 'B8')]; break; }
      if (wd === 0) { out.steps = [S('Отдых', 0, null)]; break; }
      if (wd === 6) { out.steps = [S('Долгая прогулка или футбол с друзьями', 60, 'B8')]; break; }
      out.title = [1, 3, 5].includes(wd) ? 'Спорт: сила' : 'Спорт: бег';
      out.steps = [1, 3, 5].includes(wd) ? SPORT_STRENGTH(ww) : SPORT_RUN();
      if (w > 0 && [1, 3, 5].includes(wd)) out.note = `Неделя ${w}: +${2 * ww} повторений к началу`;
      break;
    }
    case 'free':
      out.steps = [S('Аниме 1–2 серии — только после плана дня', 0, 'D2'), S('Заметь 3 детали о людях вокруг (как говорят, что делают руками)', 0, 'U4')];
      break;
    case 'book': {
      const b = bookFor(date);
      if (b) { out.title = `Книга: ${b.short}`; out.steps = [S(`${b.title}: ${b.part}`, 25, 'R5'), S('Закрой книгу и напиши 3 главные идеи своими словами', 5, 'M2'), S('Найди один пример идеи из своей жизни', 0, 'M8')]; }
      else out.steps = [S('Читать 20–30 минут на английском', 25, 'R5')];
      break;
    }
    case 'journal':
      out.steps = [S('Дневник: что получилось, что нет (форма внизу)', 3, 'U3'), S('3 благодарности за день', 1, 'U7'), S('3 задачи на завтра — первая про IELTS', 1, 'D3'), S('Отметить день в трекере', 0, 'D5')];
      break;
    case 'sleep':
      out.steps = [S('Телефон в другую комнату', 0, 'D1'), S('Лечь до 23:00 — 8 часов сна', 0, 'B5')];
      break;
    case 'review':
      out.steps = [S('Обзор недели: сколько дней из 5, балл пробника, что мешало, что меняю (вкладка «Прогресс»)', 20, 'D8'), S('Anki — повтор', 10, 'M1')];
      break;
    case 'rest':
      out.steps = [];
      break;
    default: {
      if (kind.startsWith('skill:')) {
        const sk = (ctx.skills || []).find(s => 'skill:' + s.id === kind);
        if (sk) { out.title = `Навык: ${sk.name}`; out.steps = skillSteps(sk, date); out.area = 'mind'; }
      } else if (block.steps_text) {
        out.steps = block.steps_text.split('\n').filter(Boolean).map(t => S(t.trim(), 0, null));
      }
    }
  }
  out.steps = out.steps.map((s, i) => ({ ...s, area: s.area || out.area, key: `${block.id}:${i}` }));
  return out;
}

// ---------- Модуль «Как учиться чему угодно» ----------
export const LEARN_METHOD = [
  { t: 'Разбей навык на части и выбери 20% главного', d: 'Любой навык — это набор маленьких умений. Запиши 8–10 частей и выбери 2, которые дают больше всего результата. Начинаешь только с них.' },
  { t: 'Первые 20 часов осознанной практики', d: 'Не «смотреть видео про навык», а делать сам. 20 часов — это 40 минут в день месяц. После них ты уже не новичок, а дальше идёт быстрее.' },
  { t: 'Активное вспоминание и повторения', d: 'Закрой источник и вспомни сам. Карточки в Anki повторяй через 1, 3, 7, 14 дней — так знание уходит в долгую память.' },
  { t: 'Метод Фейнмана', d: 'Объясни тему так, будто рассказываешь младшему брату. Где запнулся — там пробел. Вернись к источнику и закрой его.' },
  { t: 'Обратная связь и ошибки', d: 'Покажи результат тому, кто умеет лучше (учитель, друг, Claude) или сравни с образцом. Одна исправленная ошибка ценнее часа повторения того, что уже умеешь.' },
  { t: 'Проверка прогресса раз в неделю', d: 'В воскресенье: что стало лучше, что мешало, что меняю. Запиши одним абзацем.' },
];

export function buildSkillPlan(name, months, minutes, partsText) {
  const parts = (partsText || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  const days = months * 30;
  const hours20Days = Math.ceil(1200 / minutes);
  return { parts, days, hours20Days, created: new Date().toISOString() };
}
export function skillSteps(sk, date) {
  const d = diffDays(date, sk.start_date);
  if (d < 0 || d >= (sk.plan?.days || sk.months * 30)) return [];
  const parts = sk.plan?.parts?.length ? sk.plan.parts : null;
  const min = sk.daily_minutes || 30;
  const hours = Math.round((d * min) / 6) / 10;
  if (d < 2) return [
    S(d === 0 ? `Разбей «${sk.name}» на 8–10 частей, запиши их` : `Выбери 2 самые важные части «${sk.name}» (20%) и найди 1 хороший источник`, min, null, 'mind'),
  ];
  const first20 = d < (sk.plan?.hours20Days || Math.ceil(1200 / min));
  const focus = parts ? (first20 ? parts[d % Math.min(2, parts.length)] : parts[d % parts.length]) : (first20 ? 'одна из 2 главных частей' : 'следующая часть навыка');
  const steps = [
    S(`${first20 ? 'Осознанная практика' : 'Практика'}: ${focus} — ${Math.round(min * 0.7)} мин (уже ~${hours} ч из 20)`, Math.round(min * 0.7), null, 'mind'),
    S('Активное вспоминание: закрой источник и повтори по памяти', Math.round(min * 0.15), 'M2', 'mind'),
  ];
  if (dow(date) === 3) steps.push(S('Метод Фейнмана: объясни сегодняшнее простыми словами', 5, 'M8', 'mind'));
  if (dow(date) === 5) steps.push(S('Обратная связь: покажи результат или сравни с образцом', 10, null, 'mind'));
  if (dow(date) === 0) steps.push(S('Недельная проверка: что стало лучше, что меняю', 5, 'D8', 'mind'));
  return steps;
}

export const PHASE_LABEL = date => date < PLAN_START ? 'Подготовка' : date <= EXAM_DAY ? `Неделя ${weekIdx(date)} · ${WEEKS[Math.min(weekIdx(date), 5)].focus.split(':')[0].split('.')[0]}` : 'Программирование и поступление';

// ---------- Психологическая стратегия выхода из зоны комфорта ----------
export const COMFORT_INTRO = 'С точки зрения нейробиологии и поведенческой психологии то, что с тобой происходит, — не «слабый характер» и не «лень». Это три конкретных механизма мозга:';

export const COMFORT_MECHANISMS = [
  {
    id: 'dopamine',
    icon: 'sparkles',
    title: 'Ложный дофамин от планирования',
    text: 'Когда ты настраиваешь приложение, строишь план или долго обсуждаешь цели с ИИ, мозг выделяет дофамин так, будто ты уже победил. После этого энергия резко падает, и делать само дело уже не хочется.',
  },
  {
    id: 'threat',
    icon: 'shield',
    title: 'Мозг читает выход из комфорта как угрозу',
    text: 'Большой блок «IELTS 1 ч 50 мин» активирует миндалину (центр боли и тревоги) — и мозг тут же «спасает» тебя привычным комфортом (телефоном, видео, кроватью).',
  },
  {
    id: 'allornothing',
    icon: 'refresh',
    title: 'Ловушка «всё или ничего»',
    text: 'Стоит пропустить один блок — приходит чувство вины → мозг говорит «день всё равно испорчен, начну идеально завтра» → и ты снова возвращаешься в комфорт.',
  },
];

export const COMFORT_RULES = [
  {
    n: 1,
    id: '2min',
    tag: 'Эффект Зейгарник',
    title: 'Правило смешного минимума (2 минуты)',
    text: 'Запрети себе думать про «2 часа IELTS» или «30 минут спорта». Договорись с собой честно: «Я открываю задание ровно на 2 минуты. Прозвенит таймер — я имею полное право всё закрыть и лечь обратно». Мозг не боится 2 минут и пускает тебя за стол. А через 2 минуты включается эффект Зейгарник (незавершённое действие тянет продолжить), и в 7–8 случаях из 10 ты сам продолжишь дальше. Именно для этого кнопка «Старт 2 мин» есть прямо в письмах и блоках дня.',
  },
  {
    n: 2,
    id: 'env',
    tag: '20 секунд трения',
    title: 'Меняй среду, а не силу воли (правило 20 секунд трения)',
    text: 'Сила воли садится к вечеру как батарейка. Сделай комфорт неудобным (+20 секунд усилий), а дело — в один клик:',
    bullets: [
      'Перед началом блока уноси телефон физически в другую комнату / на высокую полку (не рядом на столе!).',
      'Ещё вечером положи тетрадь/книгу открытой на столе и оставь нужную вкладку открытой на ноутбуке.',
    ],
  },
  {
    n: 3,
    id: 'ifthen',
    tag: 'Метод Питера Гольвитцера',
    title: 'Запрограммируй «Если — То» (метод Питера Гольвитцера)',
    text: 'В момент лени мозг всегда выиграет спор. Решение принимается заранее, одной фразой:',
    bullets: [
      '«ЕСЛИ в 16:00 мне хочется открыть Reels/YouTube → ТО я кладу телефон на шкаф, умываюсь холодной водой и нажимаю «Старт 2 мин»».',
      '«ЕСЛИ прозвенел звонок ИИ → ТО я сначала встаю на ноги, и только потом кладу трубку».',
    ],
  },
  {
    n: 4,
    id: 'never2',
    tag: 'Джеймс Клир',
    title: 'Правило «Никогда не пропускай дважды» (Джеймс Клир)',
    text: 'Срыв на 1 день — нормальная часть пути, за него нельзя себя ругать (вина только глубже толкает в комфорт). Единственное железное правило: на следующий день сделай хотя бы 1% — нажми в приложении «Минимум» и закрой 1 шаг. Цепочка важнее идеальности.',
  },
  {
    n: 5,
    id: 'rule31',
    tag: 'Сначала действие',
    title: 'Правило 3:1 (меньше разговоров о целях — больше микродействий)',
    text: 'Прежде чем писать ИИ или строить новый план, сделай 1 маленькое физическое действие (1 галочка или 2-минутный таймер). Сначала действие → потом награда и обсуждение. Тогда мозг начнёт связывать дофамин именно с выполнением, а не с мечтами.',
  },
];

export const DEFAULT_ENV_CHECKS = [
  { id: 'env-phone', timing: 'Перед блоком', text: 'Унёс телефон физически в другую комнату / на высокую полку (+20 сек трения)' },
  { id: 'env-desk', timing: 'С вечера', text: 'Положил тетрадь/книгу открытой на столе и оставил нужную вкладку открытой на ноутбуке' },
];

export const DEFAULT_IF_THEN = [
  {
    id: 'it-1600',
    trigger: 'в 16:00 мне хочется открыть Reels/YouTube',
    action: 'я кладу телефон на шкаф, умываюсь холодной водой и нажимаю «Старт 2 мин»',
    kind: 'focus',
  },
  {
    id: 'it-call',
    trigger: 'прозвенел звонок ИИ',
    action: 'я сначала встаю на ноги, и только потом кладу трубку',
    kind: 'call',
  },
];

// ---------- 7 учителей ИИ и настройки «Мозга» ----------
export const DEFAULT_AI_PREFS = {
  teacher: 'brain',
  strictness: 'strict', // 'strict' | 'balanced' | 'gentle'
  simpleExplain: true,  // объяснять простым языком (как ребёнку — метод Фейнмана)
  webMode: 'auto',      // 'auto' | 'always' | 'off'
  quizAfter: true,      // мини-проверка понимания в конце урока
  customRules: '',
  autoSpeak: false,     // автоматически озвучивать каждый ответ ИИ в чате
  voiceAutoLoop: true,  // в голосовом режиме слушать дальше после ответа ИИ
  voiceRate: 1,         // скорость речи: 0.85 | 1 | 1.15 | 1.3 | 1.5
  voiceLang: 'ru-RU',   // язык микрофона: 'ru-RU' | 'en-US'
  voiceName: '',        // голос Gemini TTS (пусто = общий голос приложения)
};

export const AI_TEACHERS = [
  {
    id: 'brain',
    name: 'Главный Мозг',
    short: 'Мозг',
    icon: 'globe',
    color: 'var(--accent)',
    badge: 'Интернет · Как ребёнку',
    desc: 'Центральный мозг всей программы: ищет любые данные в интернете, открывает ссылки, объясняет самые сложные темы простым языком (понятно даже ребёнку) и управляет всем приложением.',
    criteria: ['Поиск в интернете', 'Чтение ссылок', 'Метод Фейнмана', 'Управление днём'],
    hello: 'Я — Главный Мозг программы. Найду любые данные в интернете, объясню любую тему простым языком (как ребёнку) и доведу до реального понимания. Могу также перестроить твой день, поставить звонок или разобрать фото/PDF.',
    chips: [
      'Найди в интернете и объясни простым языком, как устроен интернет',
      'Составь пошаговый план на 1-й месяц IELTS с нуля',
      'Позвони мне в 19:00 и предупреди о делах',
      'Что мне делать прямо сейчас?',
    ],
  },
  {
    id: 'ielts',
    name: 'Учитель IELTS',
    short: 'IELTS',
    icon: 'unis',
    color: 'var(--c-ielts)',
    badge: 'Строгий экзаменатор',
    desc: 'Критичный экзаменатор мирового уровня: знает все официальные Band Descriptors (0–9) по Writing, Speaking, Reading и Listening, все ловушки, стратегии и тайминг. Никаких поблажек — честный балл и исправление каждой ошибки.',
    criteria: ['TR/TA · CC · LR · GRA', 'Speaking P1–P3', 'Reading T/F/NG', 'Listening ловушки'],
    hello: 'Я — твой строгий экзаменатор IELTS. Проверю эссе, Speaking, Reading и Listening по всем официальным критериям (0–9), покажу каждую ошибку и дам чёткие стратегии на Band 6.5–8+.',
    chips: [
      'Как правильно пройти 1-й месяц подготовки к IELTS по неделям?',
      'Объясни все 4 критерия Writing Task 2 и покажи разницу Band 5.5 vs 7.5',
      'Дай стратегию для Reading True / False / Not Given с ловушками',
      'Потренируй со мной Speaking Part 2 и оцени строго по критериям',
    ],
  },
  {
    id: 'cs',
    name: 'Учитель Computer Science',
    short: 'CS',
    icon: 'code',
    color: 'var(--c-code)',
    badge: 'Строгий · Perfect',
    desc: 'Строгий CS-профессор и Senior-инженер: учит программированию, алгоритмам, структурам данных, Big-O, архитектуре ЭВМ, сетям, ОС, базам данных и математике чётко и до идеального понимания (perfect).',
    criteria: ['Алгоритмы и Big-O', 'Python / C++ / JS / SQL', 'Edge Cases & Review', 'Архитектура и ОС'],
    hello: 'Я — твой строгий учитель Computer Science. Разберём любой код, алгоритм, структуру данных, сети, БД или архитектуру компьютера от первых принципов — с сухой трассировкой, Big-O и крайними случаями до уровня perfect.',
    chips: [
      'Объясни Big-O и сложность алгоритмов простым языком с примерами на Python',
      'Составь идеальный roadmap по Computer Science с нуля до олимпиад и вуза',
      'Дай задачу по алгоритмам (массивы / два указателя) и проверь моё решение строго',
      'Объясни, как работают процессор, RAM, стек и куча внутри компьютера',
    ],
  },
  {
    id: 'psych',
    name: 'Учитель психологии',
    short: 'Психология',
    icon: 'brain',
    color: 'var(--c-mind)',
    badge: 'Все виды психологии',
    desc: 'Обучает ВСЕМ видам и школам психологии научно и системно: когнитивная, КПТ, нейропсихология, социальная (влияние), психология личности, возрастная, EQ, психоанализ и экзистенциальная — с экспериментами и практикой.',
    criteria: ['КПТ и когнитивная', 'Нейропсихология', 'Социальная и влияние', 'Личность и EQ'],
    hello: 'Я — твой учитель психологии. Разберём все направления и виды психологии — от нейробиологии мозга и КПТ до социальной психологии влияния и эмоционального интеллекта — научно, просто и с живой практикой.',
    chips: [
      'Объясни все основные виды и направления психологии простым языком (карта науки)',
      'Как работают дофамин, миндалина и стресс с точки зрения нейропсихологии?',
      'Разбери главные когнитивные искажения Канемана и как не попадаться в них',
      'Объясни принципы влияния Роберта Чалдини на реальных примерах',
    ],
  },
  {
    id: 'motivation',
    name: 'Наставник по мотивации',
    short: 'Мотивация',
    icon: 'flame',
    color: 'var(--warn)',
    badge: 'Строгий коуч действий',
    desc: 'Бескомпромиссный коуч по дисциплине и выходу из зоны комфорта: режет отговорки, ломает ложный дофамин планирования (3:1), запускает старт на 2 минуты, меняет среду (+20 сек) и строит «Если — То».',
    criteria: ['Правило 2 мин', '3:1 действие > слова', 'Среда +20 сек', 'Без оправданий'],
    hello: 'Я — твой строгий наставник по мотивации и дисциплине. Никаких пустых лозунгов — разберём, почему ты сливаешься, уберём отговорки и запустим конкретное действие прямо сейчас.',
    chips: [
      'Мне лень садиться за IELTS прямо сейчас — разбери меня жёстко и запусти',
      'Помоги настроить сильные правила «Если — То» на вечер',
      'Я сорвался вчера — как вернуться сегодня по правилу «Не пропускай дважды»?',
      'Разбери мой день и покажи, где я обманываю себя ложным дофамином',
    ],
  },
  {
    id: 'selfdev',
    name: 'Учитель саморазвития',
    short: 'Саморазвитие',
    icon: 'target',
    color: 'var(--ok)',
    badge: 'Системы · Мета-обучение',
    desc: 'Архитектор личной эффективности и науки обучения: Active Recall, интервальные повторения (Anki), метод Фейнмана, Deep Work, привычки, сон, энергия, чтение и критическое мышление. Отсекает «иллюзию продуктивности».',
    criteria: ['Active Recall · Anki', 'Deep Work', 'Привычки и энергия', 'Критическое мышление'],
    hello: 'Я — учитель саморазвития и науки обучения. Помогу учиться в 2–3 раза эффективнее, выстроить сильную систему привычек, Deep Work, сна и памяти — по строгим измеримым критериям.',
    chips: [
      'Научи меня учиться в 3 раза быстрее: Active Recall + Anki + метод Фейнмана',
      'Проверь мой распорядок дня по критериям энергии, сна и Deep Work',
      'Как правильно читать сложные книги, чтобы запоминать 80% смысла?',
      'Помоги построить систему саморазвития на 6 месяцев без выгорания',
    ],
  },
  {
    id: 'comms',
    name: 'Наставник по речи и лидерству',
    short: 'Лидерство',
    icon: 'users',
    color: 'var(--c-uni)',
    badge: 'Soft Skills · Интервью',
    desc: 'Строгий тренер по сильной речи, аргументации, личным границам, переговорам, харизме и интервью (вузы, стипендии, IT). Разбирает формулировки, убирает логические дыры и тренирует в ролевых диалогах.',
    criteria: ['Аргументация', 'Личные границы', 'Переговоры', 'Интервью в вуз / IT'],
    hello: 'Я — наставник по речи, мышлению и лидерству. Научу говорить чётко, держать личные границы, выигрывать в споре фактами и уверенно проходить интервью в вузы и IT.',
    chips: [
      'Потренируй со мной интервью на стипендию в зарубежный вуз (вопрос за вопросом)',
      'Как спокойно держать личные границы и говорить «нет» без чувства вины?',
      'Научи сильной структуре аргументации (тезис → доказательство → вывод)',
      'Как отвечать на провокации спокойно и с позиции силы?',
    ],
  },
];


