import { Allow, IsEmail, IsString, MaxLength } from "class-validator";

export class RequestPasswordResetDto {
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class ConfirmPasswordResetDto {
  @Allow()
  token: unknown;

  @IsString()
  @MaxLength(72)
  password: string;

  @IsString()
  @MaxLength(72)
  passwordConfirmation: string;
}
