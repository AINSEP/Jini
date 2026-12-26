import { describe, expect, it } from 'vitest';
import { quoteImageCost } from '../catalog.js';

describe('quoteImageCost', () => {
    const flux = { provider: 'deepinfra', model: 'black-forest-labs/FLUX-2-pro', size: '1024x1024' };

    it('quotes published rates with their source, and says unknown for the rest', () => {
        expect(quoteImageCost(flux)).toEqual({
            status: 'quoted', minUsd: 0.03, maxUsd: 0.045,
            source: { url: 'https://deepinfra.com/black-forest-labs/FLUX-2-pro', checkedOn: '2026-12-22' },
        });
        expect(quoteImageCost({ ...flux, referenceImages: [{}] })).toMatchObject({ status: 'unknown' });
        expect(quoteImageCost({ provider: 'deepinfra', model: 'Qwen/Qwen-Image-3.0-Pro', size: '1536x1024', count: 2, referenceImages: [{}] }))
            .toMatchObject({ minUsd: 0.0743, maxUsd: 0.0743 });
        const gpt = { provider: 'openai', model: 'gpt-image-2', size: '1024x1024', quality: 'medium', count: 4 };
        expect(quoteImageCost(gpt)).toMatchObject({ minUsd: 0.212, maxUsd: 0.212, excludes: 'prompt input tokens' });
        expect(quoteImageCost({ ...gpt, quality: 'auto' })).toMatchObject({ status: 'unknown' });
        expect(quoteImageCost({ ...gpt, model: 'gpt-image-1.5' })).toMatchObject({ status: 'unknown' });
    });

    it('includes reference images with valid dimensions in the quote', () => {
        expect(quoteImageCost({ ...flux, referenceImages: [{ width: 1024, height: 1024 }] }))
            .toMatchObject({ status: 'quoted', minUsd: 0.045, maxUsd: 0.075 });
    });

    it('rejects an unsafe image count before rounding can produce an infinite quote', () => {
        expect(quoteImageCost({ ...flux, count: Number.MAX_VALUE })).toMatchObject({ status: 'unknown' });
    });

    it.each([
        { width: -1024, height: 1024 },
        { width: 1024, height: Infinity },
        { width: 1024.5, height: 1024 },
    ])('leaves reference image cost unknown for invalid dimensions %o', dimensions => {
        expect(quoteImageCost({ ...flux, referenceImages: [dimensions] })).toEqual({
            status: 'unknown',
            reason: 'Reference image dimensions are needed to price its input.',
        });
    });
});
