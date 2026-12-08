export function Privacy() {
  return (
    <article className="panel">
      <h1>Privacidad</h1>
      <p>
        WeList permite pedir canciones y votar mediante el enlace público de un
        evento. El organizador del evento puede ayudarte con consultas sobre los
        datos.
      </p>
      <h2>Sesión, búsquedas y votos</h2>
      <p>
        Guardamos un identificador aleatorio en tu navegador para reconocer tu
        sesión, mantener tu límite de tres votos y recuperar acciones
        pendientes. Guardamos una huella de ese identificador en el servidor. Si
        borras los datos del sitio, pierdes el acceso a los votos asociados a
        esa sesión.
      </p>
      <p>
        Registramos los votos, las canciones solicitadas, las veces que se
        inició una visita a los perfiles configurados y la confirmación de
        acceso al evento. El DJ ve el ranking y cifras agregadas. El público
        puede ver el ranking del evento activo.
      </p>
      <h2>Servicios externos</h2>
      <p>
        Cloudflare aloja el sitio y Convex procesa la sesión, los votos y las
        solicitudes. WeList procesa el título o artista que buscás y consulta
        al proveedor cuando usa un catálogo externo. Los enlaces a perfiles de
        Instagram y a servicios de música abren sus propios sitios y se rigen
        por sus políticas de privacidad.
      </p>
      <p>
        Cuando usamos una copia local del catálogo de MusicBrainz, WeList hace
        la búsqueda en su propio servidor. Si hay una carátula disponible, tu
        navegador puede pedir la imagen directamente a Cover Art Archive y a
        Internet Archive. Estos servicios pueden recibir tu dirección IP al
        entregar la imagen.
      </p>
      <h2>Conservación</h2>
      <p>
        Las sesiones vencen a los 30 días. Los eventos cerrados y sus votos se
        eliminan a partir de los 30 días mediante una tarea periódica. El
        catálogo guarda temporalmente coincidencias para reutilizarlas durante
        el evento.
      </p>
    </article>
  );
}
