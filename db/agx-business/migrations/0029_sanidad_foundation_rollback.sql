-- Rollback de 0029 (FASE 6A.1). 0029 es FORWARD-ONLY en producción con datos:
-- este archivo solo es válido con las CUATRO tablas sanitarias vacías. El runner
-- lo bloquea si alguna tiene filas y, fuera del runner, también aborta aquí.

do $$
begin
  if exists (select 1 from agx.sanidad_aplicaciones)
     or exists (select 1 from agx.sanidad_tratamientos)
     or exists (select 1 from agx.sanidad_diagnosticos)
     or exists (select 1 from agx.sanidad_productos) then
    raise exception 'rollback 0029: hay datos sanitarios; 0029 es forward-only (corregir con una migración posterior)';
  end if;
end
$$;

drop table agx.sanidad_aplicaciones;
drop table agx.sanidad_tratamientos;
drop table agx.sanidad_diagnosticos;
drop table agx.sanidad_productos;

drop function agx.fn_sanidad_aplicaciones_guard();
drop function agx.fn_sanidad_tratamientos_guard();
drop function agx.fn_sanidad_diagnosticos_guard();
drop function agx.fn_sanidad_productos_guard();
