import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * For `@Public()` routes whose response depends on who is asking. Attaches
 * the user when a valid bearer token is sent and otherwise lets the request
 * through anonymously, so a missing or expired token never causes a 401.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = unknown>(
    err: Error | null,
    user: TUser | false,
  ): TUser {
    return (err || !user ? undefined : user) as TUser;
  }
}
