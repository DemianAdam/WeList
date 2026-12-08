import { useState, type FormEvent } from "react";

type Draft = { name: string; profiles: string[] };

export function EventSetup({
  disabled,
  start,
}: {
  disabled: boolean;
  start: (draft: Draft) => Promise<boolean>;
}) {
  const [preview, setPreview] = useState<Draft | null>(null);
  const [error, setError] = useState<{
    field?: string;
    message: string;
  } | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (disabled) return;
    const form = e.currentTarget;
    const fields = new FormData(form);
    const name = String(fields.get("eventName") ?? "").trim();
    const handles = ["profile1", "profile2"].map((field) =>
      String(fields.get(field) ?? "")
        .trim()
        .replace(/^@/, "")
        .toLowerCase(),
    );
    const invalid =
      !name || name.length > 80
        ? {
            field: "eventName",
            message: "Escribe un nombre de hasta 80 caracteres.",
          }
        : !/^[a-z0-9._]{1,30}$/.test(handles[0])
          ? {
              field: "profile1",
              message: "Escribe un usuario de Instagram válido.",
            }
          : handles[1] && !/^[a-z0-9._]{1,30}$/.test(handles[1])
            ? {
                field: "profile2",
                message: "Escribe un usuario de Instagram válido.",
              }
            : handles[0] === handles[1]
              ? { field: "profile2", message: "Elige dos perfiles diferentes." }
              : null;
    setError(invalid);
    if (invalid) {
      form
        .querySelector<HTMLInputElement>(`input[name="${invalid.field}"]`)
        ?.focus();
      return;
    }
    const profiles = handles.filter(Boolean);
    if (preview?.name !== name || preview.profiles.join() !== profiles.join()) {
      setPreview({ name, profiles });
      return;
    }
    if (await start(preview)) {
      form.reset();
      setPreview(null);
    } else {
      setError({
        message:
          "No pudimos iniciar el evento. Revisa el aviso e inténtalo nuevamente.",
      });
    }
  }

  function fieldError(field: string) {
    return error?.field === field
      ? { "aria-invalid": true, "aria-describedby": "event-form-error" }
      : {};
  }

  return (
    <section className="panel">
      <h2>Prepara la próxima noche</h2>
      <form
        noValidate
        onSubmit={submit}
        onInput={() => {
          setPreview(null);
          setError(null);
        }}
      >
        <label>
          Nombre del evento
          <input
            name="eventName"
            required
            maxLength={80}
            {...fieldError("eventName")}
          />
        </label>
        <label>
          Perfil de Instagram 1 (obligatorio)
          <input
            name="profile1"
            required
            maxLength={31}
            placeholder="usuario"
            {...fieldError("profile1")}
          />
        </label>
        <label>
          Perfil de Instagram 2 (opcional)
          <input
            name="profile2"
            maxLength={31}
            placeholder="usuario"
            {...fieldError("profile2")}
          />
        </label>
        {error && (
          <p id="event-form-error" role="alert">
            {error.message}
          </p>
        )}
        {preview && (
          <div className="notice">
            {preview.name} ·{" "}
            {preview.profiles.map((profile) => `@${profile}`).join(" + ")} · Los
            perfiles no se podrán modificar.
          </div>
        )}
        <button disabled={disabled} className="primary">
          {preview ? "Iniciar evento" : "Revisar evento"}
        </button>
      </form>
    </section>
  );
}
