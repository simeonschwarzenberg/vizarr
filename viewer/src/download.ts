export function downloadCanvasAsPng(canvas: HTMLCanvasElement): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("The browser could not create a PNG from the canvas."));
          return;
        }

        let url: string | null = null;
        try {
          const objectUrl = URL.createObjectURL(blob);
          url = objectUrl;
          const link = document.createElement("a");
          link.href = objectUrl;
          link.download = "vizarr.png";
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
          resolve();
        } catch (error) {
          if (url) {
            URL.revokeObjectURL(url);
          }
          reject(error);
        }
      }, "image/png");
    } catch (error) {
      reject(error);
    }
  });
}
