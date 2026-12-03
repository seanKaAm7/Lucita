const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const executablePath = path.join(root, 'release/mac-arm64/DevLog Agent.app/Contents/MacOS/DevLog Agent');
const shots = path.join(root, 'docs/design-review/attachments');
const noteId = 'legacy';
const noteText = '합성 첨부 검수\n파일 가져오기 뒤에도 이 메모를 보존한다.';
const picked = { name: '선택한 예제.txt', type: 'text/plain', bytes: Buffer.from('합성 텍스트 예제\n') };
const dropped = { name: '드롭한 참고.txt', type: 'text/plain', bytes: Buffer.from('합성 참고 자료\n') };
const pasted = {
  name: '붙여넣은 이미지.png', type: 'image/png',
  bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAEElEQVR4nGOwbiiHIwacHAAVGg5ZnDNNjgAAAABJRU5ErkJggg==', 'base64'),
};
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const region = (page) => page.getByRole('region', { name: '첨부 자료', exact: true });
const attachmentsList = (page) => region(page).getByRole('list', { name: '첨부 자료 목록' });
const editor = (page) => page.getByRole('textbox', { name: '메모', exact: true });

function list(page) {
  return page.evaluate((id) => window.devlog.attachments.list({ noteId: id }), noteId);
}

async function assertImagePreview(page, id) {
  assert.deepEqual(await page.evaluate((attachmentId) => window.devlog.attachments.preview({ id: attachmentId }), id), {
    mediaType: pasted.type, dataBase64: pasted.bytes.toString('base64'),
  });
}

function privateCopy(profile, attachment) {
  return path.join(profile, 'devlog.sqlite3.attachments', attachment.id);
}

async function openWindow(app, profile) {
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await fs.realpath(profile));
  const page = await app.firstWindow();
  page.setDefaultTimeout(10_000);
  await page.waitForFunction(() => document.querySelector('[aria-label="메모"]')?.readOnly === false);
  await region(page).waitFor();
  return page;
}

async function capture(page, mode, filename) {
  await page.getByLabel('외관', { exact: true }).selectOption(mode);
  await page.waitForFunction((appearance) => getComputedStyle(document.documentElement).colorScheme === appearance, mode);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: path.join(shots, filename) });
}

async function pasteImage(page) {
  const handled = await editor(page).evaluate((target, { name, type, base64 }) => {
    const clipboardData = new DataTransfer();
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    clipboardData.items.add(new File([bytes], name, { type }));
    const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    return !target.dispatchEvent(event);
  }, { name: pasted.name, type: pasted.type, base64: pasted.bytes.toString('base64') });
  assert.equal(handled, true);
}

async function assertAttachment(page, profile, fixture) {
  await attachmentsList(page).getByText(fixture.name, { exact: true }).waitFor();
  const attachment = (await list(page)).find(({ originalName }) => originalName === fixture.name);
  assert.ok(attachment);
  assert.deepEqual(attachment, {
    id: attachment.id, noteId, revision: 1, kind: fixture.type.startsWith('image/') ? 'image' : 'text',
    originalName: fixture.name, mediaType: fixture.type, byteSize: fixture.bytes.length,
    contentHash: createHash('sha256').update(fixture.bytes).digest('hex'),
    purpose: 'reference', placementHint: '', rightsStatus: 'unconfirmed',
  });
  assert.deepEqual(await fs.readFile(privateCopy(profile, attachment)), fixture.bytes);
  return attachment;
}

async function openDetails(page, name) {
  const details = attachmentsList(page).locator('details').filter({ hasText: name });
  if (await details.getAttribute('open') === null) {
    await details.locator('summary').press('Enter');
  }
  await details.getByLabel('용도', { exact: true }).waitFor();
  return details;
}

async function previewText(page) {
  const details = await openDetails(page, picked.name);
  await button(details, '첨부 미리보기').press('Enter');
  const preview = details.getByLabel('첨부 원문 미리보기', { exact: true });
  await preview.waitFor();
  assert.equal(await preview.textContent(), picked.bytes.toString('utf8'));
  await button(details, '미리보기 닫기').press('Enter');
  await details.locator('summary').press('Enter');
}

async function previewImage(page) {
  const details = await openDetails(page, pasted.name);
  await button(details, '첨부 미리보기').press('Enter');
  const preview = details.getByRole('img', { name: `${pasted.name} 미리보기`, exact: true });
  await preview.waitFor();
  assert.deepEqual(await preview.evaluate(async (image) => {
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }), [4, 3]);
  await preview.scrollIntoViewIfNeeded();
}

async function updateAttachment(page, original) {
  const details = await openDetails(page, original.originalName);
  const placementHint = '중첩 리스트 설명 바로 아래';
  await details.getByLabel('용도', { exact: true }).selectOption('body');
  await details.getByLabel('배치 요청', { exact: true }).fill(placementHint);
  await button(details, '첨부 설정 저장').press('Enter');
  await region(page).getByText('첨부 설정을 저장했어요.', { exact: true }).waitFor();
  const updated = (await list(page)).find(({ id }) => id === original.id);
  assert.deepEqual(updated, { ...original, purpose: 'body', placementHint, revision: 2 });
  return updated;
}

async function removeAttachment(page, profile, attachment) {
  const details = await openDetails(page, attachment.originalName);
  await button(details, '첨부 제거').click();
  await button(details, '제거 확인').press('Enter');
  await attachmentsList(page).getByText(attachment.originalName, { exact: true }).waitFor({ state: 'detached' });
  assert.equal((await list(page)).some(({ id }) => id === attachment.id), false);
  await assert.rejects(fs.access(privateCopy(profile, attachment)), { code: 'ENOENT' });
}

async function run() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'devlog-attachment-e2e-'));
  const profile = path.join(directory, 'profile');
  const file = path.join(directory, picked.name);
  let app;
  const launch = () => _electron.launch({ executablePath, args: [
    `--user-data-dir=${profile}`, '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND',
  ], timeout: 30_000 });

  try {
    await fs.writeFile(file, picked.bytes);
    await fs.mkdir(shots, { recursive: true });
    app = await launch();
    let page = await openWindow(app, profile);
    // 네이티브 대화 상자의 반환값만 대체한다. preload, IPC 및 파일 읽기는 원본 패키지에서 실행한다.
    await app.evaluate(({ dialog }, selected) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [selected] });
    }, file);
    assert.deepEqual(await list(page), []);
    await editor(page).fill(noteText);
    await page.getByText('로컬에 저장됨', { exact: true }).waitFor();

    await button(region(page), '파일 추가').press('Enter');
    const document = await assertAttachment(page, profile, picked);
    await previewText(page);
    await pasteImage(page);
    const image = await assertAttachment(page, profile, pasted);
    await assertImagePreview(page, image.id);
    await region(page).drop({ files: { name: dropped.name, mimeType: dropped.type, buffer: dropped.bytes } });
    const drop = await assertAttachment(page, profile, dropped);
    assert.equal((await list(page)).length, 3);

    const updated = await updateAttachment(page, image);
    await previewImage(page);
    await capture(page, 'light', 'fixture-attachments-light.png');
    await removeAttachment(page, profile, drop);
    assert.equal(await editor(page).inputValue(), noteText);

    await app.close();
    app = await launch();
    page = await openWindow(app, profile);
    assert.deepEqual((await list(page)).sort((a, b) => a.id.localeCompare(b.id)),
      [updated, document].sort((a, b) => a.id.localeCompare(b.id)));
    await assert.rejects(fs.access(privateCopy(profile, drop)), { code: 'ENOENT' });
    assert.equal(await editor(page).inputValue(), noteText);
    const details = await openDetails(page, image.originalName);
    assert.equal(await details.getByLabel('용도', { exact: true }).inputValue(), 'body');
    assert.equal(await details.getByLabel('배치 요청', { exact: true }).inputValue(), updated.placementHint);
    assert.deepEqual(await fs.readFile(privateCopy(profile, image)), pasted.bytes);
    await assertImagePreview(page, image.id);
    await previewImage(page);
    await capture(page, 'dark', 'fixture-attachments-dark.png');
    console.log('원본 arm64 패키지 첨부 선택·붙여넣기·드롭·이미지 미리보기·배치 저장·삭제·재실행 복구 검증 통과');
  } finally {
    if (app) await app.close();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
