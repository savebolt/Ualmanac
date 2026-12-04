<script lang="ts">
  let { class: klass = "" }: { class?: string } = $props();
  const rays = Array.from({ length: 24 }, (_, i) => i * 15);
</script>

<svg
  class="almanac-scene {klass}"
  viewBox="0 0 640 420"
  preserveAspectRatio="xMidYMid slice"
  fill="none"
  xmlns="http://www.w3.org/2000/svg"
  aria-hidden="true"
>
  <rect width="640" height="420" fill="#001030" />

  <!-- A block-printed patch of night sky. -->
  <path
    fill="#006080"
    d="M348 0H640V176C607 192 582 187 552 169C515 147 489 145 451 137C397 125 390 77 348 54L386 48L348 0Z"
  />
  <path
    fill="#007A9A"
    d="M444 0H640V112C606 128 576 119 548 97C514 70 480 56 444 43L480 35L444 0Z"
    opacity=".55"
  />

  <!-- Crescent and hand-cut stars. -->
  <circle cx="126" cy="105" r="79" fill="#F2F0E8" />
  <circle cx="165" cy="75" r="76" fill="#001030" />
  <g fill="#F2F0E8">
    <path d="M267 35C270 57 277 64 299 67C277 70 270 77 267 99C264 77 257 70 235 67C257 64 264 57 267 35Z" />
    <path d="M215 126C217 139 222 144 235 146C222 148 217 153 215 166C213 153 208 148 195 146C208 144 213 139 215 126Z" />
    <path d="M72 18C74 30 79 35 91 37C79 39 74 44 72 56C70 44 65 39 53 37C65 35 70 30 72 18Z" />
  </g>
  <g fill="#80C0B0">
    <path d="M310 111C312 123 317 128 329 130C317 132 312 137 310 149C308 137 303 132 291 130C303 128 308 123 310 111Z" />
    <path d="M44 177C46 187 50 191 60 193C50 195 46 199 44 209C42 199 38 195 28 193C38 191 42 187 44 177Z" />
    <circle cx="237" cy="25" r="4" />
    <circle cx="197" cy="85" r="4" />
    <circle cx="276" cy="157" r="3" />
    <circle cx="90" cy="211" r="4" />
    <circle cx="231" cy="191" r="3" />
  </g>
  <g fill="#F2F0E8" opacity=".8">
    <circle cx="36" cy="91" r="3" />
    <circle cx="191" cy="32" r="3" />
    <circle cx="291" cy="184" r="4" />
    <circle cx="326" cy="74" r="3" />
    <circle cx="52" cy="140" r="2.5" />
  </g>

  <!-- Comets and flowing celestial ribbons. -->
  <g fill="#80C0B0">
    <path d="M375 26C430 50 472 51 524 26C488 62 437 72 375 42L405 40L375 26Z" />
    <path d="M456 67C510 76 552 72 603 42C575 83 523 99 456 80L487 78L456 67Z" />
    <path d="M290 69C349 100 357 164 411 190C465 216 517 197 568 172C532 215 477 237 424 216C353 189 352 119 290 69Z" />
    <path d="M314 99C356 132 369 188 421 218C462 242 507 235 548 219C511 248 466 259 422 239C359 211 355 148 314 99Z" />
    <path d="M330 135C364 164 377 213 420 241C454 263 491 264 527 254C495 274 455 280 419 261C366 234 362 178 330 135Z" />
    <path d="M347 173C375 199 388 237 423 260C449 278 480 283 509 278C481 292 449 292 421 277C378 253 373 211 347 173Z" />
  </g>
  <g fill="#F2F0E8">
    <path d="M502 24L576 52L568 58L495 29Z" />
    <path d="M557 99L621 119L615 126L551 105Z" />
    <circle cx="578" cy="55" r="7" />
    <circle cx="622" cy="123" r="6" />
  </g>

  <!-- Eight-point printer's star. -->
  <g transform="translate(553 198)">
    <path
      fill="#F2F0E8"
      d="M0-49L13-22L36-36L25-11L49 0L25 11L36 36L13 22L0 49L-13 22L-36 36L-25 11L-49 0L-25-11L-36-36L-13-22Z"
    />
    <path
      fill="#001030"
      transform="scale(.68)"
      d="M0-49L13-22L36-36L25-11L49 0L25 11L36 36L13 22L0 49L-13 22L-36 36L-25 11L-49 0L-25-11L-36-36L-13-22Z"
    />
    <path fill="#50B0B0" d="M0-23L6-6L23 0L6 6L0 23L-6 6L-23 0L-6-6Z" />
    <circle r="5" fill="#F2F0E8" />
  </g>

  <!-- Seafoam botanical silhouettes, deliberately solid like a screen print. -->
  <g fill="#80C0B0">
    <path d="M27 420C53 350 45 279 20 219C62 258 76 333 53 420H27Z" />
    <path d="M55 420C90 346 82 284 69 233C107 277 112 347 82 420H55Z" />
    <path d="M78 420C119 374 129 320 114 272C150 317 137 380 105 420H78Z" />
    <path d="M48 348C24 330 12 301 12 269C39 289 52 316 48 348Z" />
    <path d="M75 316C99 296 107 269 103 239C82 260 71 286 75 316Z" />
    <path d="M48 381C21 370 5 348 0 320C29 333 46 353 48 381Z" />
    <path d="M98 382C123 369 137 347 140 320C115 334 99 355 98 382Z" />
  </g>
  <g fill="#50B0B0">
    <path d="M0 420V303C25 334 35 374 28 420H0Z" />
    <path d="M11 420C40 390 49 355 40 321C67 351 61 391 43 420H11Z" />
    <path d="M102 420C140 399 161 367 164 329C132 350 111 381 102 420Z" />
  </g>

  <!-- Botanical green on the opposite side. -->
  <g fill="#008860">
    <path d="M606 420C576 349 583 285 615 226C598 292 619 352 634 420H606Z" />
    <path d="M575 420C546 361 546 303 566 253C563 310 585 362 601 420H575Z" />
    <path d="M546 420C513 379 503 335 514 291C538 328 550 372 546 420Z" />
    <path d="M590 351C616 329 629 299 628 266C601 289 588 319 590 351Z" />
    <path d="M565 323C538 306 524 282 522 252C548 269 564 293 565 323Z" />
    <path d="M613 379C635 365 640 347 640 323V402L613 379Z" />
    <path d="M541 377C514 367 494 347 486 320C515 331 535 350 541 377Z" />
  </g>
  <path fill="#50B0B0" d="M628 420C606 382 609 346 632 313L640 305V420H628Z" />

  <!-- A small sunburst and constellation anchor the lower scene. -->
  <g transform="translate(202 329)" stroke="#80C0B0" stroke-width="2">
    {#each rays as angle (angle)}
      <path d="M0-31V-51" transform="rotate({angle})" />
    {/each}
    <circle r="28" fill="#001030" stroke="none" />
    <path
      fill="#F2F0E8"
      stroke="none"
      d="M0-31L8-10L29-18L16 0L29 18L8 10L0 31L-8 10L-29 18L-16 0L-29-18L-8-10Z"
    />
    <circle r="6" fill="#50B0B0" stroke="none" />
  </g>
  <g stroke="#F2F0E8" stroke-width="1.5" opacity=".85">
    <path d="M350 361L391 319L438 343L479 301L510 353L438 343L449 391L350 361Z" />
    <g fill="#F2F0E8" stroke="none">
      <path d="M350 351L353 358L360 361L353 364L350 371L347 364L340 361L347 358Z" />
      <path d="M391 309L394 316L401 319L394 322L391 329L388 322L381 319L388 316Z" />
      <path d="M438 333L441 340L448 343L441 346L438 353L435 346L428 343L435 340Z" />
      <path d="M479 291L482 298L489 301L482 304L479 311L476 304L469 301L476 298Z" />
      <path d="M510 343L513 350L520 353L513 356L510 363L507 356L500 353L507 350Z" />
      <path d="M449 382L452 388L458 391L452 394L449 400L446 394L440 391L446 388Z" />
    </g>
  </g>
  <g fill="#80C0B0">
    <circle cx="281" cy="287" r="3" />
    <circle cx="313" cy="325" r="4" />
    <circle cx="332" cy="281" r="2.5" />
    <circle cx="544" cy="287" r="3" />
  </g>
</svg>

<style>
  .almanac-scene {
    display: block;
    width: 100%;
    height: 100%;
  }
</style>
