import { describe, expect, it } from 'vitest';
import { decryptPage, deriveKey, encryptPage, isEncryptedText, readEncrypted } from './crypto';

// wave88: a changed encrypted file must fail closed — still locked,
// decryptPage null — never throw, hang, or read as an ordinary page
const plain = '---\ntags: [secret]\n---\nMy diary.\n';

async function sealed(): Promise<string> {
  const pageKey = await deriveKey('correct horse', new Uint8Array(16).fill(7), 100_000);
  return encryptPage(plain, pageKey);
}

describe('wave88 encrypted header corruption', () => {
  it('A1 iterations past the WebCrypto range decrypt to null, not a throw', async () => {
    const file = (await sealed()).replace('iterations: 100000', 'iterations: 9999999999');
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('A2 iterations inside the range but absurd are bounded before deriving', async () => {
    const file = (await sealed()).replace('iterations: 100000', 'iterations: 4000000000');
    expect(isEncryptedText(file)).toBe(true);
    // deriving 4e9 rounds would hang the unlock for hours; the header
    // must hand decryptPage a bounded count instead
    expect(readEncrypted(file)?.iterations).toBeLessThanOrEqual(2_400_000);
  });

  it('A3 a salt that is not base64 keeps the page locked, not ordinary', async () => {
    const file = (await sealed()).replace(/^salt: .*$/m, 'salt: "!!!"');
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('A4 an iv that is not base64 keeps the page locked, not ordinary', async () => {
    const file = (await sealed()).replace(/^iv: .*$/m, 'iv: "!!!"');
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('A5 infinite iterations decrypt to null, not a throw', async () => {
    const file = (await sealed()).replace('iterations: 100000', 'iterations: .inf');
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('B1 the right password still opens it and a wrong one still fails', async () => {
    const file = await sealed();
    expect((await decryptPage(file, 'correct horse'))?.plain).toBe(plain);
    expect(await decryptPage(file, 'wrong')).toBeNull();
  });

  it('B2 a tampered body stays locked and decrypts to null', async () => {
    const file = await sealed();
    const lines = file.split('\n');
    const at = lines.findIndex((line) => /^[A-Za-z0-9+/=]{20,}$/.test(line));
    const line = lines[at]!;
    lines[at] = (line[0] === 'A' ? 'B' : 'A') + line.slice(1);
    const tampered = lines.join('\n');
    expect(isEncryptedText(tampered)).toBe(true);
    expect(await decryptPage(tampered, 'correct horse')).toBeNull();
  });

  it('B3 ordinary pages mentioning the marker are not encrypted', async () => {
    expect(isEncryptedText('# Notes\n\nmorrow-encrypted is a marker.\n')).toBe(false);
    expect(isEncryptedText('---\nmorrow-encrypted: rot13\n---\nplain\n')).toBe(false);
    expect(isEncryptedText(plain)).toBe(false);
  });

  it('C1 an oversized salt is refused, not derived with', async () => {
    const huge = Buffer.from(new Uint8Array(10_000).fill(1)).toString('base64');
    const file = (await sealed()).replace(/^salt: .*$/m, `salt: ${huge}`);
    expect(isEncryptedText(file)).toBe(true);
    expect(readEncrypted(file)?.salt.length).toBe(0);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('C2 missing salt or iv lines stay locked and decrypt to null', async () => {
    const file = await sealed();
    for (const broken of [file.replace(/^salt: .*\n/m, ''), file.replace(/^iv: .*\n/m, '')]) {
      expect(isEncryptedText(broken)).toBe(true);
      await expect(decryptPage(broken, 'correct horse')).resolves.toBeNull();
    }
  });

  it('C3 a wrong-length iv stays locked and decrypts to null', async () => {
    const short = Buffer.from(new Uint8Array(5).fill(2)).toString('base64');
    const file = (await sealed()).replace(/^iv: .*$/m, `iv: ${short}`);
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });

  it('C4 a CRLF copy of the file still opens', async () => {
    const file = (await sealed()).replace(/\n/g, '\r\n');
    expect(isEncryptedText(file)).toBe(true);
    expect((await decryptPage(file, 'correct horse'))?.plain).toBe(plain);
  });

  it('C5 fractional iterations floor to the count the key was derived with', async () => {
    const file = (await sealed()).replace('iterations: 100000', 'iterations: 100000.9');
    expect(readEncrypted(file)?.iterations).toBe(100_000);
    expect((await decryptPage(file, 'correct horse'))?.plain).toBe(plain);
  });

  it('C6 downgraded iterations do not weaken or open the page', async () => {
    const file = (await sealed()).replace('iterations: 100000', 'iterations: 1');
    expect(isEncryptedText(file)).toBe(true);
    await expect(decryptPage(file, 'correct horse')).resolves.toBeNull();
  });
});
