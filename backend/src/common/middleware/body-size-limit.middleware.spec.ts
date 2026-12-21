import {
  Body,
  Controller,
  HttpCode,
  INestApplication,
  MiddlewareConsumer,
  Module,
  NestModule,
  Post,
  Req,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { HttpExceptionFilter } from '../filters/http-exception.filter';
import { parseBodySize, parseBodySizeOverrides } from '../body-size-limit.util';
import { BodySizeLimitMiddleware } from './body-size-limit.middleware';

const handlerSpy = jest.fn();

@Controller()
class ProbeController {
  @Post('default')
  @HttpCode(200)
  default(@Body() body: unknown, @Req() req: { rawBody?: Buffer }) {
    handlerSpy();
    return { body, raw: req.rawBody?.toString('utf8') };
  }

  @Post('large/:id/upload')
  @HttpCode(200)
  large(@Body() body: { text: string }) {
    return { length: body.text.length };
  }

  @Post('small/nested/route')
  @HttpCode(200)
  small() {
    return {};
  }
}

@Module({
  controllers: [ProbeController],
  providers: [
    {
      provide: ConfigService,
      useValue: {
        get: (key: string) =>
          ({
            MAX_REQUEST_BODY_SIZE: '100b',
            REQUEST_BODY_SIZE_OVERRIDES:
              'POST /large/:id/upload=1kb, /small/*=20b',
          })[key],
      },
    },
  ],
})
class ProbeModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(BodySizeLimitMiddleware).forRoutes('*');
  }
}

describe('BodySizeLimitMiddleware', () => {
  let app: INestApplication;

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [ProbeModule],
    }).compile();

    app = module.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix('api');
    app.useGlobalFilters(new HttpExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => handlerSpy.mockClear());

  const post = (path: string) =>
    request(app.getHttpServer() as never).post(`/api${path}`);

  it('rejects an oversized body with 413', async () => {
    const res = await post('/default').send({ text: 'a'.repeat(200) });

    expect(res.status).toBe(413);
    expect(res.body.error).toEqual({
      code: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds the limit of 100 bytes',
      details: { limitBytes: 100 },
    });
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it('rejects before parsing, so an oversized malformed body is still a 413', async () => {
    const res = await post('/default')
      .set('Content-Type', 'application/json')
      .send(`{"text": ${'a'.repeat(200)}`);

    expect(res.status).toBe(413);
  });

  it('rejects an oversized chunked body that declares no Content-Length', async () => {
    const req = post('/default')
      .set('Content-Type', 'application/json')
      .set('Transfer-Encoding', 'chunked');
    req.write(JSON.stringify({ text: 'a'.repeat(200) }));
    const res = await req;

    expect(res.status).toBe(413);
  });

  it('accepts a within-limit body and keeps the raw body', async () => {
    const res = await post('/default').send({ text: 'ok' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ body: { text: 'ok' }, raw: '{"text":"ok"}' });
  });

  it('reports malformed JSON within the limit as 400', async () => {
    const res = await post('/default')
      .set('Content-Type', 'application/json')
      .send('{"text":');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('applies a per-route override that raises the limit', async () => {
    const accepted = await post('/large/42/upload').send({
      text: 'a'.repeat(500),
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ length: 500 });

    const rejected = await post('/large/42/upload').send({
      text: 'a'.repeat(2000),
    });
    expect(rejected.status).toBe(413);
  });

  it('applies a wildcard override that lowers the limit', async () => {
    const res = await post('/small/nested/route').send({
      text: 'a'.repeat(50),
    });

    expect(res.status).toBe(413);
  });

  it('refuses malformed configuration', () => {
    expect(parseBodySize('5mb')).toBe(5 * 1024 * 1024);
    expect(() => parseBodySize('lots')).toThrow('Invalid body size');
    expect(() => parseBodySize('0')).toThrow('Invalid body size');
    expect(() => parseBodySizeOverrides('markets=5mb')).toThrow(
      'Invalid body size override',
    );
  });
});
