import { describe, it, expect } from 'vitest';
import { DiagnosticsError } from '../../services/diagnostics-service.js';
import { HidError } from '../../services/hid-reader.js';
import { BadRequestError } from '../errors.js';
import { reported } from './hardware-routes.js';

describe('reported', () => {
  it('maps reader and diagnostics failures to 400 with their message', async () => {
    await expect(reported(() => { throw new HidError('Key not found'); })).rejects.toMatchObject({
      statusCode: 400,
      description: 'Key not found',
    });
    await expect(reported(() => { throw new DiagnosticsError('nope'); })).rejects.toBeInstanceOf(BadRequestError);
  });

  it('lets every other error through untouched', async () => {
    const boom = new TypeError('boom');
    await expect(reported(() => { throw boom; })).rejects.toBe(boom);
    await expect(reported(async () => { throw boom; })).rejects.toBe(boom);
    await expect(reported(() => 7)).resolves.toBe(7);
  });
});
