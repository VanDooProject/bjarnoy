// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { DemoTradeError } from '../lib/map/WorldModel';
import { apiErrorMessage, rejectionCodeOf } from './apiErrors';
import apiErrorsEn from './locales/en/apiErrors.json';

function apiError(rejection?: string, error?: string): ApiError {
  return new ApiError(409, { detail: 'rejected', rejection, error });
}

const REJECTION_CODES = Object.keys(apiErrorsEn.rejections);

describe('apiErrors', () => {
  it('has a translated message for every cataloged rejection code', () => {
    for (const code of REJECTION_CODES) {
      const message = apiErrorMessage(apiError(code), 'fallback text');
      expect(message, code).not.toBe('fallback text');
      expect(message, code).not.toBe(code);
    }
  });

  it('shows the rate-limit text for a 429 from the route-planning endpoints', () => {
    const err = new ApiError(429, { detail: 'limited', rejection: 'RouteRateLimited' });
    expect(rejectionCodeOf(err)).toBe('RouteRateLimited');
    expect(apiErrorMessage(err, 'fallback text')).toBe(apiErrorsEn.rejections.RouteRateLimited);
  });

  it('says how far the route search got when a trip is too long to plan', () => {
    const err = new ApiError(409, { detail: 'too long', rejection: 'RouteTooLong', routeProgressPercent: 42 });
    expect(apiErrorMessage(err, 'fallback text')).toBe(
      "This trip exceeded the server's route limit. Planning stopped at 42% of the straight-line distance.",
    );
  });

  it('still renders a too-long trip when the server sent no progress', () => {
    const message = apiErrorMessage(apiError('RouteTooLong'), 'fallback text');
    expect(message).toContain('route limit');
    expect(message).not.toContain('{percent}');
  });

  it('reads the rejection code off an ApiError problem', () => {
    expect(rejectionCodeOf(apiError('NotEnoughResources'))).toBe('NotEnoughResources');
  });

  it('falls back to the AuthErrorResponse error code when there is no rejection', () => {
    expect(rejectionCodeOf(apiError(undefined, 'premium_required'))).toBe('premium_required');
    expect(apiErrorMessage(apiError(undefined, 'premium_required'), 'fallback text')).not.toBe('fallback text');
  });

  it('reads the rejection code off a DemoTradeError', () => {
    const err = new DemoTradeError('OfferNotOpen');
    expect(rejectionCodeOf(err)).toBe('OfferNotOpen');
    expect(apiErrorMessage(err, 'fallback text')).not.toBe('fallback text');
  });

  it('falls back to the caller-supplied text when there is no rejection code', () => {
    expect(apiErrorMessage(apiError(), 'fallback text')).toBe('fallback text');
    expect(apiErrorMessage(new Error('boom'), 'fallback text')).toBe('fallback text');
  });

  it('falls back to the caller-supplied text for an unrecognized rejection code', () => {
    expect(apiErrorMessage(apiError('NotARealRejection'), 'fallback text')).toBe('fallback text');
  });

  it('says the server was unreachable when the request got no answer', () => {
    expect(apiErrorMessage(new ApiError(0, undefined), 'fallback text')).toBe(apiErrorsEn.transport.network);
  });

  it('says the server failed on a 5xx without a rejection code', () => {
    expect(apiErrorMessage(new ApiError(500, undefined), 'fallback text')).toBe(apiErrorsEn.transport.server);
    expect(apiErrorMessage(new ApiError(503, { detail: 'down' }), 'fallback text')).toBe(apiErrorsEn.transport.server);
  });
});
