package com.nth.notaai;

import android.graphics.Bitmap;
import android.graphics.Color;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Collections;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35,manifest=Config.NONE)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class PhotoEditTest {
    @Test public void previewRoutingAppliesOnlyToPhotoEditsInTheOptInBuild() {
        String vision = "https://nth-nota-vision.bdredenbach.workers.dev/v1/vision";
        String version = "584e82ef-e466-46da-904a-33960e2028e3";
        assertEquals("nth-nota-vision=\"" + version + "\"", Gateway.photoEditOverride(vision + "/edit",version));
        assertNull(Gateway.photoEditOverride(vision + "/edit",""));
        assertNull(Gateway.photoEditOverride(vision,version));
        assertNull(Gateway.photoEditOverride(Gateway.ROOT + "chat",version));
        assertNull(Gateway.photoEditOverride(Gateway.ROOT + "write",version));
    }

    @Test public void outputSurvivesHistoryCleanupAndHasItsOwnPhoto() throws Exception {
        ChatImages store = new ChatImages(RuntimeEnvironment.getApplication());
        Bitmap bitmap=Bitmap.createBitmap(16,12,Bitmap.Config.ARGB_8888);
        bitmap.eraseColor(Color.BLUE);
        ByteArrayOutputStream buffer=new ByteArrayOutputStream();
        assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG,100,buffer));
        bitmap.recycle();
        JSONObject output=store.saveEdit(Base64.encodeToString(buffer.toByteArray(),Base64.NO_WRAP),false,null);
        assertEquals(16,output.getInt("width"));
        assertEquals(12,output.getInt("height"));
        String id=output.getString("id");
        store.cleanUnreferenced(Collections.singletonList("{\"turns\":[{\"editedImage\":"+output+"}]}"));
        assertEquals(255,store.bytes(id)[0]&255);
        assertEquals(216,store.bytes(id)[1]&255);
        store.cleanUnreferenced(Collections.emptyList());
        assertThrows(IOException.class,()->store.bytes(id));
    }
    @Test public void onlyDenseRepeatedMarksBuildATextileGuide() {
        int w=160,h=160;
        int[] pixels=new int[w*h];
        java.util.Arrays.fill(pixels,0xffc45039);
        assertNull(TextileMarkerGuide.map(pixels,w,h));
        int[] colors={0xffffffff,0xff328bd6,0xff000000};
        for(int row=0;row<5;row++) for(int col=0;col<5;col++){
            for(int y=0;y<13;y++) for(int x=0;x<13;x++) pixels[(15+26*row+y)*w+15+26*col+x]=colors[col%3];
        }
        byte[] labels=TextileMarkerGuide.map(pixels,w,h);
        assertNotNull(labels);
        assertEquals(1,labels[20*w+20]);assertEquals(2,labels[20*w+46]);assertEquals(3,labels[20*w+72]);
        assertEquals(1,labels[20*w+30]);assertEquals(0,labels[159*w+159]);
        int[] guide=TextileMarkerGuide.render(pixels,w,h,labels,w,h);
        assertEquals(0xffe1e1de,guide[20*w+20]);assertEquals(0xff2d84d3,guide[20*w+46]);
        assertEquals(0xff9e968c,guide[20*w+72]);assertEquals(pixels[159*w+159],guide[159*w+159]);
    }
    @Test public void clearMarginsAreMeasuredAndVisibleYarnIsFlagged() {
        int w=100,h=100;
        byte[] map=new byte[w*h];
        int[] result=new int[w*h];
        java.util.Arrays.fill(map,(byte)1);java.util.Arrays.fill(map,7500,10000,(byte)3);
        java.util.Arrays.fill(result,0xff877967);
        assertTrue(TextileMarkerGuide.framing(map,w,h).contains("bottom 25%"));
        assertFalse(TextileMarkerGuide.visibleYarnInRemoval(result,map,w,h));
        java.util.Arrays.fill(result,7500,10000,0xffeeeeee);
        assertFalse(TextileMarkerGuide.visibleYarnInRemoval(result,map,w,h));
        for(int i=7500;i<10000;i++)if(i%4<2)result[i]=0xffc4c4c4;
        assertTrue(TextileMarkerGuide.visibleYarnInRemoval(result,map,w,h));
    }
    @Test public void refusesTextAndMissingConsent() {
        ChatImages store=new ChatImages(RuntimeEnvironment.getApplication());
        assertThrows(IOException.class,()->store.saveEdit("bm8gcGljdHVyZQ==",true,null));
        assertThrows(IOException.class,()->new Gateway().vision(new JSONObject().put("edit",true),new byte[0]));
    }
}
