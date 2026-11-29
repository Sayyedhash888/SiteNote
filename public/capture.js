const screenshots = (() => {
  const encode = (image, source) => import('./snapshot-encoding.js').then(module => module.encodeSnapshot(image, source));

  function matches(width, height, viewport) {
    return width > 0 && height > 0 && viewport.width > 0 && viewport.height > 0 &&
      Math.abs(width * viewport.height - height * viewport.width) <=
      Math.max(width * viewport.height * .03, viewport.width, viewport.height);
  }

  return { encode, matches };
})();
