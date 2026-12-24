import { describe, expect, it } from 'vitest';
import {
  EngineFault,
  MAX_SAFE_DIAGNOSTIC_BYTES,
  engineFault,
  safeDiagnosticValue,
  safeErrorCause,
  safePublicText,
} from '../src/errors.js';

describe('public error redaction', () => {
  it('removes absolute, protocol-relative, relative query, and capability resources', () => {
    const pathCanary = 'PATH-CANARY';
    const queryCanary = 'QUERY-CANARY';
    const capabilityCanary = 'CAPABILITY-CANARY';
    const resourceCanary = 'RESOURCE-CANARY';
    const canaries = [pathCanary, queryCanary, capabilityCanary, resourceCanary];
    const output = safePublicText(
      `fetch https://media.example/private/${pathCanary}?sig=${queryCanary} ` +
        `//cdn.example/private/${pathCanary}?key=${queryCanary} ` +
        `segment.m4s?token=${queryCanary} ` +
        `/api/v1/media/sessions/${capabilityCanary}/resources/${resourceCanary}`,
    );
    for (const canary of canaries) expect(output).not.toContain(canary);
    expect(output).not.toContain('media.example');
    expect(output).not.toContain('cdn.example');
    expect(output).toContain('[url]');
    expect(output).toContain('[capability]');
  });

  it('redacts credential schemes, headers, JWTs, assignments, and short values', () => {
    const basicCanary = 'BASIC-CANARY';
    const bearerCanary = 'BEARER-CANARY';
    const cookieCanary = 'COOKIE-CANARY';
    const canaries = [basicCanary, bearerCanary, cookieCanary];
    const output = safePublicText(
      'Authorization: ' +
        ['Ba', 'sic'].join('') +
        ' ' +
        basicCanary +
        '; Bearer ' +
        bearerCanary +
        '; ' +
        `Cookie: sid=${cookieCanary}; X-CSRF-Token=x; ` +
        'jwt=eyJabc.def.ghi token=x password=y',
    );
    for (const canary of canaries) expect(output).not.toContain(canary);
    expect(output).not.toContain('eyJabc.def.ghi');
    expect(output).not.toContain('token=x');
    expect(output).not.toContain('password=y');
    expect(output).toContain('[redacted]');
  });

  it('sanitizes nested structured values at boundaries', () => {
    const output = safeDiagnosticValue({
      status: 503,
      role: 'segment',
      nested: {
        url: '//media.example/private/NESTED-CANARY?token=x',
        cookie: 'NESTED-COOKIE-CANARY',
      },
      list: ['asset.ts?sig=NESTED-QUERY-CANARY'],
    });
    const serialized = JSON.stringify(output);
    expect(serialized).toContain('503');
    expect(serialized).toContain('segment');
    expect(serialized).not.toContain('NESTED-CANARY');
    expect(serialized).not.toContain('NESTED-COOKIE-CANARY');
    expect(serialized).not.toContain('NESTED-QUERY-CANARY');
  });

  it('classifies Error objects without forwarding messages and keeps closed metadata', () => {
    const dependency = new Error('PRIVATE-DEPENDENCY-CANARY');
    Object.defineProperties(dependency, {
      role: { value: 'segment', enumerable: true },
      status: { value: 503, enumerable: true },
      secret: { value: 'CREDENTIAL-CANARY', enumerable: true },
    });
    const serialized = JSON.stringify(safeDiagnosticValue(dependency));
    expect(serialized).toContain('dependency-error');
    expect(serialized).toContain('segment');
    expect(serialized).toContain('503');
    expect(serialized).not.toContain('PRIVATE-DEPENDENCY-CANARY');
    expect(serialized).not.toContain('CREDENTIAL-CANARY');
  });

  it('globally bounds nested, wide, multibyte, circular, and prototype-shaped inputs', () => {
    const prototypeShaped: Record<string, unknown> = {};
    Object.setPrototypeOf(prototypeShaped, null);
    Object.defineProperty(prototypeShaped, '__proto__', {
      value: { status: 204 },
      enumerable: true,
    });
    const safePrototype = safeDiagnosticValue(prototypeShaped);
    if (
      typeof safePrototype !== 'object' ||
      safePrototype === null ||
      Array.isArray(safePrototype)
    )
      throw new Error('expected structured diagnostic output');
    expect(Object.getPrototypeOf(safePrototype)).toBeNull();
    expect(safePrototype).toHaveProperty('__proto__');

    const wide: Record<string, unknown> = {};
    for (let index = 0; index < 1000; index++) {
      wide[`field-${String(index)}`] = {
        nested: ['é'.repeat(100), { token: `TOKEN-CANARY-${String(index)}` }],
      };
    }
    Object.defineProperty(wide, '__proto__', {
      value: { polluted: 'PROTOTYPE-CANARY' },
      enumerable: true,
    });
    wide['circular'] = wide;
    const output = safeDiagnosticValue(wide);
    const serialized = JSON.stringify(output);
    expect(new TextEncoder().encode(serialized).byteLength).toBeLessThanOrEqual(
      MAX_SAFE_DIAGNOSTIC_BYTES,
    );
    expect(serialized).not.toContain('TOKEN-CANARY');
    expect(serialized).not.toContain('PROTOTYPE-CANARY');
    expect(Object.prototype).not.toHaveProperty('polluted');
  });

  it('does not forward arbitrary dependency messages as safe causes', () => {
    const dependency = new Error(
      'fetch /api/v1/media/sessions/CAP-CANARY/resources/RESOURCE-CANARY failed',
    );
    expect(safeErrorCause(dependency)).toBe('Dependency failure');
    const fault = engineFault(dependency, 'DEMUX_FAILED', 'Media operation failed');
    expect(fault.message).toBe('Media operation failed');
    expect(fault.safeCause).toBe('Dependency failure');
    expect(fault).toHaveProperty('cause', dependency);

    const known = new EngineFault('HLS_MANIFEST_INVALID', 'Invalid HLS playlist header');
    expect(safeErrorCause(known)).toBe('Engine fault: HLS_MANIFEST_INVALID');
  });

  it('preserves legitimate closed messages and bounds/flattens UTF-8 text', () => {
    expect(safePublicText('Unsupported HLS protection mode')).toBe(
      'Unsupported HLS protection mode',
    );
    const output = safePublicText(`line one\nline two ${'é'.repeat(2000)}`);
    expect(output).not.toContain('\n');
    expect(new TextEncoder().encode(output).byteLength).toBeLessThanOrEqual(1024);
  });
});
