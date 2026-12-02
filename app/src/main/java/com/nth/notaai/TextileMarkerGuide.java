package com.nth.notaai;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import java.io.ByteArrayOutputStream;
import java.util.Arrays;

/** Expand a dense white/blue/black textile markup into an editor reference.
 * The original chat image is kept intact. Sparse or ambiguous markings use the original.
 */
final class TextileMarkerGuide {
    private static final int MAX_MAP_EDGE = 450;
    private static final int[] PALETTE = {0, 0xe1e1de, 0x2d84d3, 0};

    final byte[] jpeg;
    private final byte[] labels;
    private final int width, height;

    private TextileMarkerGuide(byte[] jpeg, byte[] labels, int width, int height) {
        this.jpeg=jpeg; this.labels=labels; this.width=width; this.height=height;
    }

    static TextileMarkerGuide prepare(byte[] source) {
        Bitmap bitmap = BitmapFactory.decodeByteArray(source, 0, source.length);
        if (bitmap == null) return null;
        try {
            int w = bitmap.getWidth(), h = bitmap.getHeight();
            double ratio = Math.min(1, MAX_MAP_EDGE / (double) Math.max(w, h));
            int mw = Math.max(1, (int) Math.round(w * ratio)), mh = Math.max(1, (int) Math.round(h * ratio));
            if (Math.min(mw, mh) < 64) return null;
            Bitmap small = Bitmap.createScaledBitmap(bitmap, mw, mh, true);
            int[] samples = new int[mw * mh];
            small.getPixels(samples, 0, mw, 0, 0, mw, mh);
            if (small != bitmap) small.recycle();
            byte[] labels = map(samples, mw, mh);
            if (labels == null) return null;
            int[] input = new int[w * h];
            bitmap.getPixels(input, 0, w, 0, 0, w, h);
            int[] out = render(input, w, h, labels, mw, mh);
            Bitmap guide = Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
            try {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                for (int quality : new int[]{92,80,65}) {
                    bytes.reset();
                    if (guide.compress(Bitmap.CompressFormat.JPEG, quality, bytes) && bytes.size() <= 1200000)
                        return new TextileMarkerGuide(bytes.toByteArray(),labels,mw,mh);
                }
                return null;
            } finally { guide.recycle(); }
        } finally { bitmap.recycle(); }
    }

    String prompt(String question, String shortHint) {
        String layout=framing(labels,width,height);
        if(question.length()+2+layout.length()<=2000)return question+"\n\n"+layout;
        if(!shortHint.isEmpty() && question.length()+2+shortHint.length()<=2000)return question+"\n\n"+shortHint;
        return question;
    }

    static String framing(byte[] labels, int w, int h) {
        String[] edge={"top","bottom","left","right"};
        StringBuilder result=new StringBuilder("Match the guide's framing exactly. Keep the neutral background empty. Do not zoom or add rows.");
        for(int side=0;side<4;side++){
            int depth=side<2?h:w, across=side<2?w:h;
            int blank=0;
            for(int band=0;band<20;band++){
                int removed=0, total=0;
                for(int d=band*depth/20;d<(band+1)*depth/20;d++)for(int j=0;j<across;j++){
                    int x=side<2?j:side==2?d:w-1-d, y=side<2?(side==0?d:h-1-d):j;
                    if(labels[y*w+x]==3)removed++;
                    total++;
                }
                if(total==0 || removed<total*.80)break;
                blank+=5;
            }
            if(blank>0)result.append(" The ").append(edge[side]).append(' ').append(blank).append("% is predominantly bare background.");
        }
        return result.toString();
    }

    // Check the high-confidence interior of cleared regions on the returned image.
    // Only obvious white or blue material counts as a miss. Leave ambiguous background alone.
    boolean visibleYarnInRemoval(Bitmap bitmap) {
        if(Math.abs((double)bitmap.getWidth()*height/(bitmap.getHeight()*width)-1)>.08)return false;
        Bitmap small=Bitmap.createScaledBitmap(bitmap,width,height,true);
        int[] pixels=new int[width*height];
        try { small.getPixels(pixels,0,width,0,0,width,height); }
        finally { if(small!=bitmap)small.recycle(); }
        return visibleYarnInRemoval(pixels,labels,width,height);
    }

    static boolean visibleYarnInRemoval(int[] pixels, byte[] labels, int w, int h) {
        int checked=0,yarn=0,textured=0, gap=Math.max(2,Math.min(w,h)/90);
        for(int y=gap;y<h-gap;y+=gap)for(int x=gap;x<w-gap;x+=gap){
            int i=y*w+x;
            if(labels[i]!=3 || labels[i-gap]!=3 || labels[i+gap]!=3 || labels[i-gap*w]!=3 || labels[i+gap*w]!=3)continue;
            int p=pixels[i],r=p>>16 & 255,g=p>>8 & 255,b=p & 255;
            if(Math.min(r,Math.min(g,b))>185 || (b>120 && b-r>65 && b-g>25)){
                yarn++;
                int lightness=light(p);
                if(Math.abs(lightness-light(pixels[i+gap]))>10 || Math.abs(lightness-light(pixels[i+gap*w]))>10)textured++;
            }
            checked++;
        }
        return checked>=30 && yarn>checked*.20 && textured>yarn*.12;
    }

    static byte[] map(int[] pixels, int w, int h) {
        int size = w * h;
        byte[] seeds = new byte[size], labels = new byte[size];
        for (int y = 1; y < h - 1; y++) for (int x = 1; x < w - 1; x++) {
            int i = y * w + x, p = pixels[i];
            int r = p >> 16 & 255, g = p >> 8 & 255, b = p & 255;
            int color = Math.min(r, Math.min(g,b)) > 239 ? 1 :
                b > 155 && b-r > 100 && b-g > 30 && g-r > 35 ? 2 : Math.max(r, Math.max(g,b)) < 18 ? 3 : 0;
            if (color != 0 && similar(p,pixels[i-1]) && similar(p,pixels[i+1]) &&
                    similar(p,pixels[i-w]) && similar(p,pixels[i+w])) seeds[i] = (byte) color;
        }
        int[] queue = new int[size], areas = new int[size / 8 + 1], counts = new int[4];
        int count = 0, covered = 0;
        // Only coherent, flat paint patches seed the guide. The median patch size sets the expansion radius.
        for (int i = 0; i < size; i++) {
            byte color = seeds[i];
            if (color == 0) continue;
            int head = 0, tail = 1;
            queue[0] = i; seeds[i] = 0;
            while (head < tail) {
                int pos = queue[head++];
                for (int d = 0; d < 4; d++) {
                    int next = pos + (d == 0 ? -1 : d == 1 ? 1 : d == 2 ? -w : w);
                    // The one-pixel frame contains no seeds, so all neighbors are in bounds.
                    if (seeds[next] == color) { seeds[next] = 0; queue[tail++] = next; }
                }
            }
            if (tail < Math.max(8, size / 4000) || tail > size / 12) continue;
            counts[color]++; covered += tail; areas[count++] = tail;
            for (int n = 0; n < tail; n++) labels[queue[n]] = color;
        }
        if (count < 12 || counts[1] < 3 || counts[2] < 2 || counts[3] < 2 ||
                covered < size / 15 || covered > size * 2 / 3) return null;
        Arrays.sort(areas, 0, count);
        int radius = Math.max(2, (int) Math.round(Math.sqrt(areas[count/2]) * .85));
        // Multi-source expansion assigns a neighborhood to the nearest patch. Limit the extent
        // so unmarked portions outside the selected motifs retain the source photograph.
        int head = 0, tail = 0;
        for (int i = 0; i < size; i++) if (labels[i] != 0) queue[tail++] = i;
        for (int step = 0; step < radius && head < tail; step++) {
            int layerEnd = tail;
            while (head < layerEnd) {
                int pos = queue[head++], x = pos % w, y = pos / w;
                for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
                    if (x+dx < 0 || x+dx >= w || y+dy < 0 || y+dy >= h) continue;
                    int next = pos + dy*w + dx;
                    if (labels[next] == 0) { labels[next] = labels[pos]; queue[tail++] = next; }
                }
            }
        }
        return labels;
    }

    static int[] render(int[] input, int w, int h, byte[] labels, int mw, int mh) {
        int[] out = input.clone();
        int stride = Math.max(1, 2*w/mw);
        // A blank matte means absence. Leaving stitch detail in removed regions can make
        // the editor recreate an entire row of motifs over the background.
        int background = backgroundColor(input, w, h);
        for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) {
            int label = labels[(y*mh/h)*mw + x*mw/w];
            if (label == 0) continue;
            int i = y*w+x;
            if (label == 3) { out[i] = background; continue; }
            int average = (light(input[y*w+Math.max(0,x-stride)]) +
                light(input[y*w+Math.min(w-1,x+stride)]) + light(input[Math.max(0,y-stride)*w+x]) +
                light(input[Math.min(h-1,y+stride)*w+x])) / 4;
            int detail = Math.max(-40, Math.min(40, light(input[i]) - average)), p = PALETTE[label];
            out[i] = 0xff000000 | channel((p>>16 & 255)+detail)<<16 |
                channel((p>>8 & 255)+detail)<<8 | channel((p & 255)+detail);
        }
        return out;
    }
    private static int backgroundColor(int[] input, int w, int h) {
        // Unpainted, low-saturation midtones at the frame edges supply a background swatch.
        int[] red = new int[2*(w+h)], green = new int[red.length], blue = new int[red.length];
        int count = 0;
        for (int side=0; side<4; side++) {
            int length=side<2?w:h;
            for (int j=0; j<length; j++) {
                int p=input[side==0?j:side==1?(h-1)*w+j:side==2?j*w:j*w+w-1];
                int r=p>>16 & 255, g=p>>8 & 255, b=p & 255, l=light(p);
                if(l<50 || l>200 || Math.max(r,Math.max(g,b))-Math.min(r,Math.min(g,b))>46)continue;
                red[count]=r;green[count]=g;blue[count++]=b;
            }
        }
        if(count<8)return 0xff9e968c;
        Arrays.sort(red,0,count);Arrays.sort(green,0,count);Arrays.sort(blue,0,count);
        return 0xff000000 | red[count/2]<<16 | green[count/2]<<8 | blue[count/2];
    }
    private static boolean similar(int a, int b) {
        return Math.abs((a>>16 & 255)-(b>>16 & 255)) < 15 &&
            Math.abs((a>>8 & 255)-(b>>8 & 255)) < 15 && Math.abs((a & 255)-(b & 255)) < 15;
    }
    private static int channel(int x) { return Math.max(0, Math.min(255,x)); }
    private static int light(int p) { return (77*(p>>16 & 255) + 150*(p>>8 & 255) + 29*(p & 255)) >> 8; }
}
