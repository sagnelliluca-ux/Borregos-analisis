import { z, ZodIssueCode } from 'zod';

/** Spanish validation messages for every form in the product. */
z.setErrorMap((issue, ctx) => {
  switch (issue.code) {
    case ZodIssueCode.invalid_type:
      return { message: issue.received === 'undefined' ? 'Campo obligatorio' : 'Tipo de dato no válido' };
    case ZodIssueCode.too_small:
      return { message: issue.type === 'string' ? `Mínimo ${issue.minimum} caracteres` : issue.type === 'array' ? `Mínimo ${issue.minimum} elementos` : `Debe ser al menos ${issue.minimum}` };
    case ZodIssueCode.too_big:
      return { message: issue.type === 'string' ? `Máximo ${issue.maximum} caracteres` : issue.type === 'array' ? `Máximo ${issue.maximum} elementos` : `Debe ser como máximo ${issue.maximum}` };
    case ZodIssueCode.invalid_string:
      return { message: issue.validation === 'email' ? 'Correo electrónico no válido' : issue.validation === 'uuid' ? 'Identificador no válido' : issue.validation === 'datetime' ? 'Fecha y hora no válidas' : 'Formato no válido' };
    case ZodIssueCode.invalid_enum_value:
      return { message: 'Opción no válida' };
    default:
      return { message: ctx.defaultError };
  }
});
