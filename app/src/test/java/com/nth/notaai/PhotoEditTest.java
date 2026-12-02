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
        JSONObject output=store.saveEdit(Base64.encodeToString(buffer.toByteArray(),Base64.NO_WRAP),false);
        assertEquals(16,output.getInt("width"));
        assertEquals(12,output.getInt("height"));
        String id=output.getString("id");
        store.cleanUnreferenced(Collections.singletonList("{\"turns\":[{\"editedImage\":"+output+"}]}"));
        assertEquals(255,store.bytes(id)[0]&255);
        assertEquals(216,store.bytes(id)[1]&255);
        store.cleanUnreferenced(Collections.emptyList());
        assertThrows(IOException.class,()->store.bytes(id));
    }
    @Test public void refusesTextAndMissingConsent() {
        ChatImages store=new ChatImages(RuntimeEnvironment.getApplication());
        assertThrows(IOException.class,()->store.saveEdit("bm8gcGljdHVyZQ==",true));
        assertThrows(IOException.class,()->new Gateway().vision(new JSONObject().put("edit",true),new byte[0]));
    }
}
